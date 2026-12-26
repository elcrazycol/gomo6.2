package achievements

// Default returns the production catalog. After the quests -> badges rework
// the catalog is badges only: there are no one-time quest ladders or rewards.
// The `achievements` table remains the mirror the frontend reads.
func Default() (*Catalog, error) {
	return NewCatalog(ProfileBadges())
}
