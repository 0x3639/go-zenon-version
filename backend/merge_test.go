package main

import (
	"testing"
	"time"
)

func TestMergeVersionEvidence(t *testing.T) {
	const ip = "8.8.8.8"
	commit := "4afd4209"
	// Each report gets the next timestamp in the order it is merged.
	report := func(evidence, name string) Node {
		n := newNode("key", ip, name, evidence, evidence)
		if evidence == "rpc" {
			n.Commit = &commit
		}
		return n
	}
	rpc := report("rpc", "v1.0.0-rc1 znn-node")
	type want struct {
		version, evidence string
		commit            bool
		seen              int // index of the report whose time LastSeen must show
	}
	unknown := ""
	for _, tc := range []struct {
		name string
		a, b Node
		// Outcomes for a then b, and for b then a.
		ab, ba want
	}{
		{"RPC and a bare peer name", rpc, report("peer", "znn-node"),
			want{"v1.0.0-rc1", "rpc", true, 0}, want{"v1.0.0-rc1", "rpc", true, 1}},
		{"RPC and a bare handshake name", rpc, report("p2p", "znn-node"),
			want{"v1.0.0-rc1", "rpc", true, 0}, want{"v1.0.0-rc1", "rpc", true, 1}},
		{"RPC and a failed processInfo read", rpc, report("peer", ""),
			want{"v1.0.0-rc1", "rpc", true, 0}, want{"v1.0.0-rc1", "rpc", true, 1}},
		{"RPC and a referral", rpc, report("discovery", ""),
			want{"v1.0.0-rc1", "rpc", true, 0}, want{"v1.0.0-rc1", "rpc", true, 1}},
		{"RPC and a newer peer version", rpc, report("peer", "v1.0.0-rc2 znn-node"),
			want{"v1.0.0-rc2", "peer", false, 1}, want{"v1.0.0-rc1", "rpc", true, 1}},
		{"RPC and another handshake version", rpc, report("p2p", "v0.0.10 znn-node"),
			want{"v0.0.10", "p2p", false, 1}, want{"v1.0.0-rc1", "rpc", true, 1}},
		{"RPC without a version and a bare handshake name", report("rpc", "devel znn-node"), report("p2p", "znn-node"),
			want{unknown, "rpc", true, 0}, want{unknown, "rpc", true, 1}},
		{"RPC without a version and an announced version", report("rpc", "devel znn-node"), report("p2p", "v0.0.10 znn-node"),
			want{"v0.0.10", "p2p", false, 1}, want{unknown, "rpc", true, 1}},
		{"handshake version, then bare handshake name", report("p2p", "v0.0.10 znn-node"), report("p2p", "znn-node"),
			want{unknown, "p2p", false, 1}, want{"v0.0.10", "p2p", false, 1}},
		{"handshake version, then bare peer name", report("p2p", "v0.0.10 znn-node"), report("peer", "znn-node"),
			want{unknown, "peer", false, 1}, want{"v0.0.10", "p2p", false, 1}},
		{"peer version, then bare handshake name", report("peer", "v0.0.10 znn-node"), report("p2p", "znn-node"),
			want{unknown, "p2p", false, 1}, want{unknown, "p2p", false, 0}},
		{"peer version, then bare peer name", report("peer", "v0.0.10 znn-node"), report("peer", "znn-node"),
			want{unknown, "peer", false, 1}, want{"v0.0.10", "peer", false, 1}},
		{"handshake version and an unnamed peer", report("p2p", "v0.0.10 znn-node"), report("peer", ""),
			want{"v0.0.10", "p2p", false, 0}, want{"v0.0.10", "p2p", false, 1}},
		{"peer version and an unnamed peer", report("peer", "v0.0.10 znn-node"), report("peer", ""),
			want{"v0.0.10", "peer", false, 0}, want{"v0.0.10", "peer", false, 1}},
		{"handshake and peer versions", report("p2p", "v0.0.10 znn-node"), report("peer", "v0.0.9 znn-node"),
			want{"v0.0.10", "p2p", false, 0}, want{"v0.0.10", "p2p", false, 1}},
		{"bare names only", report("peer", "znn-node"), report("p2p", "znn-node"),
			want{unknown, "p2p", false, 1}, want{unknown, "p2p", false, 0}},
	} {
		for _, order := range []struct {
			name          string
			first, second Node
			want          want
		}{{"in order", tc.a, tc.b, tc.ab}, {"reversed", tc.b, tc.a, tc.ba}} {
			t.Run(tc.name+"/"+order.name, func(t *testing.T) {
				stamps := []string{"2027-01-01T10:00:00Z", "2027-01-01T10:10:00Z"}
				order.first.LastSeen, order.second.LastSeen = stamps[0], stamps[1]
				nodes := map[string]Node{}
				mergeNode(nodes, order.first)
				mergeNode(nodes, order.second)
				got := nodes["key"]
				version := unknown
				if got.Version != nil {
					version = *got.Version
				}
				if version != order.want.version || got.Evidence != order.want.evidence {
					t.Errorf("version %q from %q, want %q from %q", version, got.Evidence, order.want.version, order.want.evidence)
				}
				if (got.Commit != nil) != order.want.commit {
					t.Errorf("commit = %v, want present %v", got.Commit, order.want.commit)
				}
				if got.LastSeen != stamps[order.want.seen] {
					t.Errorf("LastSeen = %s, want %s", got.LastSeen, stamps[order.want.seen])
				}
			})
		}
	}
}

// A node that upgraded from v0.0.10 keeps the old string in reportedVersions.
// That history must not turn a bare name into a version.
func TestBareNameAfterRetractionStaysUnknown(t *testing.T) {
	nodes := map[string]Node{}
	for _, name := range []string{"v1.0.0-rc1 znn-node", "znn-node", "znn-node"} {
		mergeNode(nodes, newNode("key", "8.8.8.8", name, "seed", "p2p"))
	}
	if got := nodes["key"]; got.Version != nil || len(got.ReportedVersions) != 1 {
		t.Fatalf("version %v, reported %v", got.Version, got.ReportedVersions)
	}
}

func TestRPCVersionExpiresAfterRPCGoesAway(t *testing.T) {
	start := time.Date(2027, 1, 1, 10, 0, 0, 0, time.UTC)
	stamped := func(evidence, name string, at time.Time) Node {
		n := newNode("key", "8.8.8.8", name, evidence, evidence)
		n.LastSeen = at.Format(time.RFC3339)
		return n
	}
	nodes := map[string]Node{}
	mergeNode(nodes, stamped("rpc", "v1.0.0-rc1 znn-node", start))
	// Scans every 10 minutes keep seeing the node, but never its RPC.
	for at := start.Add(10 * time.Minute); at.Sub(start) <= 25*time.Hour; at = at.Add(10 * time.Minute) {
		saved := []Node{}
		for _, n := range nodes {
			saved = append(saved, n)
		}
		nodes = recentNodes(saved, at)
		mergeNode(nodes, stamped("peer", "znn-node", at))
		mergeNode(nodes, stamped("p2p", "znn-node", at))
		known := nodes["key"].Version != nil
		if want := at.Sub(start) < 24*time.Hour; known != want {
			t.Fatalf("%s after the last RPC read: version known = %v, want %v", at.Sub(start), known, want)
		}
	}
	if got := nodes["key"]; got.Evidence != "p2p" {
		t.Fatalf("evidence = %q, want the handshake", got.Evidence)
	}
}
