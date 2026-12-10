package store

import (
	"context"

	"github.com/google/uuid"
)

// listGroupsQuery returns every group with its subtree rollups: the
// recursive CTE maps each group to every group at or below it (its
// "subtree"), and the two aggregates count the subtree's systems and
// those systems' runs. A group with no systems under it counts zero —
// the counts are rollups, not membership flags. Parameter-free: at
// group-tree scale (tens of nodes) one cheap aggregate per query.
const listGroupsQuery = `
	WITH RECURSIVE subtree AS (
		SELECT group_id AS ancestor_id, group_id AS member_id
		FROM redata_system_groups
		UNION ALL
		SELECT s.ancestor_id, g.group_id
		FROM redata_system_groups g
		JOIN subtree s ON g.parent_id = s.member_id
	),
	system_counts AS (
		SELECT s.ancestor_id, count(*) AS system_count
		FROM subtree s
		JOIN redata_systems sys ON sys.group_id = s.member_id
		GROUP BY s.ancestor_id
	),
	run_counts AS (
		SELECT s.ancestor_id, count(r.run_id) AS run_count
		FROM subtree s
		JOIN redata_systems sys ON sys.group_id = s.member_id
		JOIN redata_runs r ON r.system_id = sys.system_id
		GROUP BY s.ancestor_id
	)
	SELECT g.group_id, g.parent_id, g.name,
	       coalesce(sc.system_count, 0), coalesce(rc.run_count, 0)
	FROM redata_system_groups g
	LEFT JOIN system_counts sc ON sc.ancestor_id = g.group_id
	LEFT JOIN run_counts rc ON rc.ancestor_id = g.group_id
	ORDER BY g.name`

// ListGroups returns all groups ordered by name, each with its subtree
// systemCount/runCount. The tree is flat on the wire: the client assembles
// the hierarchy from ParentID (direction-round card 3).
func (p *Postgres) ListGroups(ctx context.Context) ([]SystemGroup, error) {
	rows, err := p.pool.Query(ctx, listGroupsQuery)
	if err != nil {
		return nil, mapErr(err)
	}
	defer rows.Close()

	var groups []SystemGroup
	for rows.Next() {
		var g SystemGroup
		if err := rows.Scan(&g.ID, &g.ParentID, &g.Name, &g.SystemCount, &g.RunCount); err != nil {
			return nil, mapErr(err)
		}
		groups = append(groups, g)
	}
	if err := rows.Err(); err != nil {
		return nil, mapErr(err)
	}
	return groups, nil
}

// subtreeSystemIDsQuery walks the group tree downward from the requested
// group and collects the systems hanging off any node of the subtree.
const subtreeSystemIDsQuery = `
	WITH RECURSIVE subtree AS (
		SELECT group_id FROM redata_system_groups WHERE group_id = $1
		UNION ALL
		SELECT g.group_id FROM redata_system_groups g
		JOIN subtree s ON g.parent_id = s.group_id
	)
	SELECT system_id FROM redata_systems
	WHERE group_id IN (SELECT group_id FROM subtree)`

// SubtreeSystemIDs returns the ids of every system in the group's subtree.
// An unknown group yields an empty list, not an error: the filter is a
// query, and "no systems under this group" is a valid answer.
func (p *Postgres) SubtreeSystemIDs(ctx context.Context, groupID uuid.UUID) ([]uuid.UUID, error) {
	rows, err := p.pool.Query(ctx, subtreeSystemIDsQuery, groupID)
	if err != nil {
		return nil, mapErr(err)
	}
	defer rows.Close()

	var ids []uuid.UUID
	for rows.Next() {
		var id uuid.UUID
		if err := rows.Scan(&id); err != nil {
			return nil, mapErr(err)
		}
		ids = append(ids, id)
	}
	if err := rows.Err(); err != nil {
		return nil, mapErr(err)
	}
	return ids, nil
}
