package main

import (
	"context"
	"crypto/ecdsa"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"log"
	"net/http"
	"os"
	"os/signal"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"

	"github.com/ethereum/go-ethereum/crypto"
	log15 "github.com/inconshreveable/log15"
	"github.com/zenon-network/go-zenon/p2p"
	"github.com/zenon-network/go-zenon/p2p/discover"
)

type config struct {
	seeds            []string
	origins          map[string]bool
	dir, port        string
	interval, budget time.Duration
	max, workers     int
}

func env(key, fallback string) string {
	if v := os.Getenv(key); v != "" {
		return v
	}
	return fallback
}
func duration(key, fallback string, min, max time.Duration) time.Duration {
	d, e := time.ParseDuration(env(key, fallback))
	if e != nil || d < min || d > max {
		log.Fatalf("invalid %s", key)
	}
	return d
}
func number(key, fallback string, min, max int) int {
	n, e := strconv.Atoi(env(key, fallback))
	if e != nil || n < min || n > max {
		log.Fatalf("invalid %s", key)
	}
	return n
}
func loadConfig() config {
	origins := map[string]bool{}
	for _, s := range strings.Split(env("ALLOWED_ORIGINS", "https://0x3639.com,https://0x3639.github.io"), ",") {
		origins[strings.TrimSpace(s)] = true
	}
	seeds := strings.Split(env("SEED_URLS", "wss://my.hc1node.com:35998,wss://node.zenonhub.io:35998,wss://node.atsocy.com:35998"), ",")
	if len(seeds) > 8 {
		log.Fatal("at most 8 seeds are supported")
	}
	for i := range seeds {
		seeds[i] = strings.TrimSpace(seeds[i])
	}
	return config{seeds, origins, env("DATA_DIR", "/data"), env("PORT", "8080"), duration("SCAN_INTERVAL", "10m", time.Minute, 24*time.Hour), duration("SCAN_BUDGET", "3m", 10*time.Second, 10*time.Minute), number("MAX_NODES", "256", 1, 1000), number("CONCURRENCY", "4", 1, 8)}
}

type store struct {
	schedule         *scheduleStore
	production       *productionStore
	mu               sync.RWMutex
	snapshot         Snapshot
	body, nodes, ips []byte
	etag             string

	// Last successful pre-release lookup, kept apart from the result because
	// usually there is none to publish. Used only by the scan goroutine.
	prereleaseCheckedAt string
}

func (s *store) publish(snapshot Snapshot) {
	body, _ := json.Marshal(snapshot)
	nodes, _ := json.Marshal(struct {
		GeneratedAt string `json:"generatedAt"`
		Nodes       []Node `json:"nodes"`
	}{snapshot.GeneratedAt, snapshot.Nodes})
	ips, _ := json.Marshal(struct {
		GeneratedAt string     `json:"generatedAt"`
		IPs         []IPRecord `json:"ips"`
	}{snapshot.GeneratedAt, uniqueIPs(snapshot.Nodes)})
	etag := fmt.Sprintf(`"%x"`, sha256.Sum256(body))
	s.mu.Lock()
	s.snapshot = snapshot
	s.body = body
	s.nodes = nodes
	s.ips = ips
	s.etag = etag
	s.mu.Unlock()
}
func (s *store) current() Snapshot { s.mu.RLock(); defer s.mu.RUnlock(); return s.snapshot }
func handler(data *store, origins map[string]bool) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("X-Content-Type-Options", "nosniff")
		w.Header().Set("Vary", "Origin")
		if origin := r.Header.Get("Origin"); origins[origin] {
			w.Header().Set("Access-Control-Allow-Origin", origin)
			w.Header().Set("Access-Control-Allow-Methods", "GET, HEAD, OPTIONS")
			w.Header().Set("Access-Control-Allow-Headers", "If-None-Match")
			w.Header().Set("Access-Control-Expose-Headers", "ETag")
		}
		if r.Method == http.MethodOptions {
			w.WriteHeader(204)
			return
		}
		if r.Method != http.MethodGet && r.Method != http.MethodHead {
			w.Header().Set("Allow", "GET, HEAD, OPTIONS")
			http.Error(w, "read-only API", 405)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		if r.URL.Path == "/api/v1/production/gaps" {
			data.production.serveGaps(w, r)
			return
		}
		if r.URL.Path == "/api/v1/production" {
			data.production.serve(w, r)
			return
		}
		if r.URL.Path == "/api/v1/production/momentums" {
			data.production.serveHistory(w, r)
			return
		}
		if r.URL.Path == "/api/v1/momentums" {
			data.schedule.serve(w, r)
			return
		}
		data.mu.RLock()
		defer data.mu.RUnlock()
		if r.URL.Path == "/healthz" || r.URL.Path == "/readyz" {
			w.Header().Set("Cache-Control", "no-store")
			if r.URL.Path == "/readyz" && len(data.snapshot.Nodes) == 0 {
				w.WriteHeader(503)
			}
			if r.Method != http.MethodHead {
				json.NewEncoder(w).Encode(map[string]any{"status": "ok", "scanning": data.snapshot.Scanning, "nodes": len(data.snapshot.Nodes), "updatedAt": data.snapshot.GeneratedAt})
			}
			return
		}
		if r.URL.Path != "/api/v1/network" && r.URL.Path != "/api/v1/nodes" && r.URL.Path != "/api/v1/ips" {
			http.Error(w, `{"error":"not found"}`, 404)
			return
		}
		w.Header().Set("Cache-Control", "public, max-age=30")
		w.Header().Set("ETag", data.etag)
		if r.Header.Get("If-None-Match") == data.etag {
			w.WriteHeader(304)
			return
		}
		if len(data.snapshot.Nodes) == 0 {
			w.Header().Set("Retry-After", "15")
			w.WriteHeader(503)
		}
		if r.Method == http.MethodHead {
			return
		}
		if r.URL.Path == "/api/v1/nodes" {
			w.Write(data.nodes)
		} else if r.URL.Path == "/api/v1/ips" {
			w.Write(data.ips)
		} else {
			w.Write(data.body)
		}
	})
}

// supersedes reports whether n replaces or refreshes the version evidence in old.
// When it does not, old keeps its LastSeen, so its version still expires.
func supersedes(old, n Node) bool {
	if n.Evidence == "rpc" {
		return true
	}
	if old.Evidence == "rpc" {
		// v1.0.0-rc1 announces only "znn-node", so a report without a version
		// does not contradict what the node's own RPC said.
		return n.Version != nil
	}
	switch {
	case n.Evidence == "p2p":
		return true
	case n.Evidence == "discovery":
		// A referral says nothing about software. Refreshing a name it did not
		// carry would keep an outdated handshake ahead of peers' reports for good.
		return old.Evidence == "discovery"
	case n.Name == "" && old.Name != "":
		// Nor does a peer listed without a name.
		return false
	case old.Evidence == "p2p":
		// A handshake outranks a peer's report, unless only one of them carries a
		// version. The announced name has then changed, probably with an upgrade.
		return (old.Version == nil) != (n.Version == nil)
	}
	return true
}

func mergeNode(nodes map[string]Node, n Node) {
	old, ok := nodes[n.ID]
	if !ok {
		if len(nodes) < 5000 {
			nodes[n.ID] = n
		}
		return
	}
	old.Sources = uniqueAll(old.Sources, n.Sources)
	old.RPCEndpoints = uniqueAll(old.RPCEndpoints, n.RPCEndpoints)
	old.ReportedVersions = uniqueAll(old.ReportedVersions, n.ReportedVersions)
	if publicIP(n.IP) {
		old.IP = n.IP
	}
	if n.TCP != 0 {
		old.TCP = n.TCP
	}
	if n.UDP != 0 {
		old.UDP = n.UDP
	}
	if !supersedes(old, n) {
		nodes[n.ID] = old
		return
	}
	if n.Evidence != "discovery" {
		old.Version = n.Version
		old.Name = n.Name
		old.Evidence = n.Evidence
		old.Commit = n.Commit
	}
	old.LastSeen = n.LastSeen
	nodes[n.ID] = old
}
func uniqueAll(a, b []string) []string {
	for _, v := range b {
		a = unique(a, v)
	}
	return a
}

func recordHandshake(nodes map[string]Node, candidate Node, name string, err error, stamp string) {
	if err == nil {
		direct := newNode(candidate.ID, candidate.IP, name, "enode://"+candidate.ID+"@"+netAddress(candidate), "p2p")
		direct.TCP, direct.UDP, direct.LastSeen = candidate.TCP, candidate.UDP, stamp
		mergeNode(nodes, direct)
	}
	n, exists := nodes[candidate.ID]
	// Failed unobserved bootstrap candidates stay in the queue ledger, not peer totals.
	if !exists || n.IP != candidate.IP || n.TCP != candidate.TCP {
		return
	}
	result := &Handshake{Status: "failed", IP: candidate.IP, Port: candidate.TCP, AttemptedAt: stamp}
	if n.Handshake != nil && n.Handshake.IP == candidate.IP && n.Handshake.Port == candidate.TCP {
		result.LastSuccessAt = n.Handshake.LastSuccessAt
	}
	if err == nil {
		result.Status = "confirmed"
		result.LastSuccessAt = stamp
	} else {
		result.Error = bounded(err.Error(), 200)
	}
	n.Handshake = result
	nodes[n.ID] = n
}

// recentNodes drops observations older than 24 hours. A version held through
// reports that could not refresh it ends here.
func recentNodes(saved []Node, at time.Time) map[string]Node {
	nodes := map[string]Node{}
	for _, n := range saved {
		if t, e := time.Parse(time.RFC3339, n.LastSeen); e == nil && at.Sub(t) < 24*time.Hour {
			nodes[n.ID] = n
		}
	}
	return nodes
}

type probeResult struct {
	node           Node
	neighbors      []Node
	udpErr, tcpErr error
	name           string
}

func runScan(ctx context.Context, c config, key *ecdsa.PrivateKey, data *store, crawl *frontier) {
	ctx, cancel := context.WithTimeout(ctx, c.budget)
	defer cancel()
	old := data.current()
	crawl.beginPass()
	nodes := recentNodes(old.Nodes, time.Now())
	sources := []Source{}
	started := now()
	limited := false
	release, prerelease := old.Release, old.Prerelease
	pillarCount, pillarChecked := old.PillarCount, old.PillarCountCheckedAt
	publish := func(scanning bool) {
		list := make([]Node, 0, len(nodes))
		for _, n := range nodes {
			list = append(list, n)
		}
		sort.Slice(list, func(i, j int) bool { return list[i].ID < list[j].ID })
		data.publish(Snapshot{SchemaVersion: 1, StartedAt: started, GeneratedAt: now(), Mode: "discovery", Nodes: list, Sources: append([]Source{}, sources...), Limited: limited, Release: release, Prerelease: prerelease, Scanning: scanning, PillarCount: pillarCount, PillarCountCheckedAt: pillarChecked, Crawl: crawl.progress()})
	}
	publish(true)
	seedCtx, seedCancel := context.WithTimeout(ctx, c.budget/4)
	defer seedCancel()
	for _, seed := range c.seeds {
		if ctx.Err() != nil {
			break
		}
		observed, source := readSeed(seedCtx, seed)
		sources = append(sources, source)
		for _, n := range observed {
			mergeNode(nodes, n)
		}
		publish(true)
	}
	for _, source := range sources {
		if source.Status == "ok" {
			var result struct {
				Count int `json:"count"`
			}
			if seedRPC(seedCtx, source.Endpoint, "embedded.pillar.getAll", &result, 0, 1) == nil && result.Count > 0 {
				pillarCount = &result.Count
				pillarChecked = now()
			}
			break
		}
	}
	if releaseNeedsRefresh(release, time.Now()) {
		if r := latestRelease(seedCtx); r != nil {
			release = r
		}
	}
	prerelease = data.refreshPrerelease(seedCtx, githubClient(), release, prerelease, time.Now())
	publish(true)
	for _, n := range nodes {
		crawl.observe(n)
	}
	// Every upstream bootstrap endpoint enters the durable queue, not a rotating subset.
	for _, raw := range p2p.DefaultSeeders {
		if n, e := discover.ParseNode(raw); e == nil {
			candidate := newNode(n.ID.String(), n.IP.String(), "", "bootstrap", "discovery")
			candidate.TCP, candidate.UDP = n.TCP, n.UDP
			crawl.observe(candidate)
		}
	}
	checkpoint := func() {
		if e := writeJSONAtomic(filepath.Join(c.dir, "network.json"), data.current()); e != nil {
			log.Printf("snapshot save: %v", e)
		}
		if e := crawl.save(c.dir); e != nil {
			log.Printf("crawl save: %v", e)
		}
	}
	publish(true)
	checkpoint()
	checked := 0
	for len(crawl.Pending) > 0 && checked < c.max && ctx.Err() == nil {
		size := min(c.workers, len(crawl.Pending), c.max-checked)
		batch := crawl.take(size)
		checked += size
		results := make(chan probeResult, size)
		for _, candidate := range batch {
			go func(n Node) {
				// Discovery is a separate UDP exchange; the TCP hello does not contain a peer list.
				udp := make(chan probeResult, 1)
				go func() {
					neighbors, err := discoverNeighbors(ctx, key, n)
					udp <- probeResult{neighbors: neighbors, udpErr: err}
				}()
				name, tcpErr := probeVersion(ctx, key, n)
				r := <-udp
				results <- probeResult{n, r.neighbors, r.udpErr, tcpErr, name}
			}(candidate)
		}
		for range size {
			r := <-results
			endpoint := "enode://" + r.node.ID + "@" + netAddress(r.node)
			source := Source{Endpoint: endpoint, Status: "error", PeerCount: len(r.neighbors), CheckedAt: now()}
			interrupted := ctx.Err() != nil && r.tcpErr != nil
			if interrupted {
				crawl.retryInterrupted(r.node)
				source.Error = "scan paused; handshake remains queued"
			} else {
				crawl.finish(r.node, r.tcpErr == nil, source.CheckedAt)
				if r.tcpErr == nil {
					source.Status = "ok"
					source.NodeID = &r.node.ID
				} else {
					source.Error = bounded(r.tcpErr.Error(), 200)
				}
			}
			if r.udpErr == nil {
				udpEndpoint := "discovery://" + netAddress(r.node)
				// This node itself answered with its authenticated identity, even if TCP declined.
				observed := newNode(r.node.ID, r.node.IP, "", udpEndpoint, "discovery")
				observed.TCP, observed.UDP = r.node.TCP, r.node.UDP
				mergeNode(nodes, observed)
				if n, exists := nodes[r.node.ID]; exists {
					n.LastDiscoveryAt = source.CheckedAt
					nodes[n.ID] = n
				}
				sources = append(sources, Source{Endpoint: udpEndpoint, Status: "ok", PeerCount: len(r.neighbors), NodeID: &r.node.ID, CheckedAt: source.CheckedAt})
			}
			if !interrupted {
				recordHandshake(nodes, r.node, r.name, r.tcpErr, source.CheckedAt)
			}
			sources = append(sources, source)
			for _, neighbor := range r.neighbors {
				mergeNode(nodes, neighbor)
				crawl.observe(neighbor)
			}
		}
		publish(true)
		checkpoint()
	}
	if len(crawl.Pending) == 0 && checked > 0 {
		crawl.CompletedPasses++
	}
	limited = len(crawl.Pending) > 0 || crawl.Capped
	publish(false)
	checkpoint()
	log.Printf("scan slice complete: %d observed nodes, %d endpoints attempted, %d queued, completed passes=%d", len(nodes), checked, len(crawl.Pending), crawl.CompletedPasses)
}
func netAddress(n Node) string {
	host := n.IP
	if strings.Contains(host, ":") {
		host = "[" + host + "]"
	}
	return host + ":" + strconv.Itoa(int(n.TCP))
}

func main() {
	c := loadConfig()
	if err := os.MkdirAll(c.dir, 0700); err != nil {
		log.Fatal(err)
	}
	log15.Root().SetHandler(log15.DiscardHandler())
	keyPath := filepath.Join(c.dir, "identity.key")
	key, err := crypto.LoadECDSA(keyPath)
	if err != nil {
		if !os.IsNotExist(err) {
			log.Fatal("cannot read identity: ", err)
		}
		key, err = crypto.GenerateKey()
		if err != nil {
			log.Fatal(err)
		}
		if err = crypto.SaveECDSA(keyPath, key); err != nil {
			log.Fatal(err)
		}
	}
	links, err := parsePillarPeers(os.Getenv("PILLAR_PEERS_JSON"))
	if err != nil {
		log.Fatal(err)
	}
	data := &store{schedule: &scheduleStore{}}
	data.schedule.publish(emptySchedule())
	initial := Snapshot{SchemaVersion: 1, StartedAt: now(), GeneratedAt: now(), Mode: "discovery", Nodes: []Node{}, Sources: []Source{}}
	if raw, e := os.ReadFile(filepath.Join(c.dir, "network.json")); e == nil {
		var saved Snapshot
		if json.Unmarshal(raw, &saved) == nil && saved.SchemaVersion == 1 && len(saved.Nodes) <= 5000 {
			initial = saved
			initial.Scanning = false
		}
	}
	data.publish(initial)
	if initial.Prerelease != nil {
		data.prereleaseCheckedAt = initial.Prerelease.CheckedAt
	}
	crawl, err := loadFrontier(c.dir)
	if err != nil {
		log.Fatal("cannot restore crawl queue: ", err)
	}
	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stop()
	go runSchedule(ctx, c, data, links)
	productionDone := make(chan struct{})
	data.production, err = openProduction(filepath.Join(c.dir, "production.sqlite"), env("PRODUCTION_SINCE", defaultProductionSince))
	if err != nil {
		log.Printf("production history disabled: %v", err)
		close(productionDone)
	} else {
		defer data.production.db.Close()
		go func() { defer close(productionDone); data.production.run(ctx, c.seeds) }()
	}
	done := make(chan struct{})
	go func() {
		defer close(done)
		for {
			runScan(ctx, c, key, data, crawl)
			delay := c.interval
			if len(crawl.Pending) > 0 {
				delay = 5 * time.Second
			}
			select {
			case <-ctx.Done():
				return
			case <-time.After(delay):
			}
		}
	}()
	server := &http.Server{Addr: ":" + c.port, Handler: handler(data, c.origins), ReadHeaderTimeout: 5 * time.Second, ReadTimeout: 10 * time.Second, WriteTimeout: 15 * time.Second, IdleTimeout: 60 * time.Second, MaxHeaderBytes: 16384}
	go func() {
		log.Printf("discovery API listening on :%s", c.port)
		if e := server.ListenAndServe(); e != nil && e != http.ErrServerClosed {
			log.Printf("HTTP server: %v", e)
			stop()
		}
	}()
	<-ctx.Done()
	shutdown, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	server.Shutdown(shutdown)
	<-productionDone
	select {
	case <-done:
	case <-shutdown.Done():
	}
}
