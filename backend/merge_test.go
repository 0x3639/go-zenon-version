package main

import (
	"errors"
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
			want{unknown, "p2p", false, 1}, want{"v0.0.10", "peer", false, 1}},
		{"peer version, then bare peer name", report("peer", "v0.0.10 znn-node"), report("peer", "znn-node"),
			want{unknown, "peer", false, 1}, want{"v0.0.10", "peer", false, 1}},
		{"handshake version and an unnamed peer", report("p2p", "v0.0.10 znn-node"), report("peer", ""),
			want{"v0.0.10", "p2p", false, 0}, want{"v0.0.10", "p2p", false, 1}},
		{"peer version and an unnamed peer", report("peer", "v0.0.10 znn-node"), report("peer", ""),
			want{"v0.0.10", "peer", false, 0}, want{"v0.0.10", "peer", false, 1}},
		{"handshake and peer versions", report("p2p", "v0.0.10 znn-node"), report("peer", "v0.0.9 znn-node"),
			want{"v0.0.10", "p2p", false, 0}, want{"v0.0.10", "p2p", false, 1}},
		{"bare handshake name and a referral", report("p2p", "znn-node"), report("discovery", ""),
			want{unknown, "p2p", false, 0}, want{unknown, "p2p", false, 1}},
		{"bare peer name and a referral", report("peer", "znn-node"), report("discovery", ""),
			want{unknown, "peer", false, 0}, want{unknown, "peer", false, 1}},
		{"bare peer name and an unnamed peer", report("peer", "znn-node"), report("peer", ""),
			want{unknown, "peer", false, 0}, want{unknown, "peer", false, 1}},
		{"two referrals", report("discovery", ""), report("discovery", ""),
			want{unknown, "discovery", false, 1}, want{unknown, "discovery", false, 1}},
		{"a referral and an unnamed peer", report("discovery", ""), report("peer", ""),
			want{unknown, "peer", false, 1}, want{unknown, "peer", false, 0}},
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
				if got.Name == "" && order.first.Name+order.second.Name != "" {
					t.Error("lost the announced name")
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

// v1.0.0-rc1 announces a bare name and rc2 announces its version. Until a new
// handshake succeeds, peers are the only ones who know about the upgrade.
func TestUpgradeIsShownBeforeTheNextHandshake(t *testing.T) {
	const stamp = "2027-01-01T13:00:00Z"
	peer := newNode("key", "8.8.8.8", "", "", "")
	nodes := map[string]Node{}
	check := func(step, version, evidence, handshake string) {
		t.Helper()
		got := nodes["key"]
		if (got.Version == nil) != (version == "") || got.Version != nil && *got.Version != version || got.Evidence != evidence || got.Handshake.Status != handshake {
			t.Fatalf("%s: version %v from %q with %s handshake, want %q from %q with %s", step, got.Version, got.Evidence, got.Handshake.Status, version, evidence, handshake)
		}
	}
	recordHandshake(nodes, peer, "znn-node", nil, stamp)
	check("before the upgrade", "", "p2p", "confirmed")
	recordHandshake(nodes, peer, "", errors.New("timed out"), stamp)
	check("restarting", "", "p2p", "failed")
	mergeNode(nodes, newNode("key", "8.8.8.8", "v1.0.0-rc2 znn-node", "seed", "peer"))
	check("reported by a peer", "v1.0.0-rc2", "peer", "failed")
	recordHandshake(nodes, peer, "v1.0.0-rc2 znn-node", nil, stamp)
	check("after the next handshake", "v1.0.0-rc2", "p2p", "confirmed")
}

// Scans every 10 minutes merge the same reports after one first observation.
// Returns how long after it the node's version first changed.
func scansUntilVersionChanges(first Node, reports ...Node) time.Duration {
	start := time.Date(2027, 1, 1, 10, 0, 0, 0, time.UTC)
	first.LastSeen = start.Format(time.RFC3339)
	nodes := map[string]Node{first.ID: first}
	for age := 10 * time.Minute; age <= 72*time.Hour; age += 10 * time.Minute {
		saved := []Node{}
		for _, n := range nodes {
			saved = append(saved, n)
		}
		nodes = recentNodes(saved, start.Add(age))
		for _, n := range reports {
			n.LastSeen = start.Add(age).Format(time.RFC3339)
			mergeNode(nodes, n)
		}
		if got := nodes[first.ID].Version; (got == nil) != (first.Version == nil) {
			return age
		}
	}
	return 0
}

func TestWhenHeldEvidenceIsReplaced(t *testing.T) {
	report := func(evidence, name string) Node { return newNode("key", "8.8.8.8", name, evidence, evidence) }
	for _, tc := range []struct {
		name    string
		first   Node
		reports []Node
		want    time.Duration
	}{
		{"RPC goes away", report("rpc", "v1.0.0-rc1 znn-node"),
			[]Node{report("peer", "znn-node"), report("p2p", "znn-node"), report("discovery", "")}, 24 * time.Hour},
		// After an upgrade only other peers can reach the node, so the bare
		// handshake must not hide the version they report.
		{"upgrade behind a closed port", report("p2p", "znn-node"),
			[]Node{report("peer", "v1.0.0 znn-node"), report("discovery", "")}, 10 * time.Minute},
	} {
		t.Run(tc.name, func(t *testing.T) {
			if got := scansUntilVersionChanges(tc.first, tc.reports...); got != tc.want {
				t.Fatalf("version changed after %s, want %s (0s means never)", got, tc.want)
			}
		})
	}
}
