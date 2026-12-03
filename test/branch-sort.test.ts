import assert from 'node:assert/strict'
import { test } from 'node:test'
import { sortBranchNames } from '../server/branch-sort.js'

test('sortBranchNames orders numeric suffixes naturally', () => {
  const branches = [
    'feat/PD-1689-10-saved-view-manager-delete-view',
    'feat/PD-1689-2-saved-view-manager-list-views',
    'feat/PD-1689-1-saved-view-manager-foundations',
    'feat/PD-1689-9-saved-view-manager-reassign-view-owner',
    'main',
    'feat/PD-1689-4-saved-view-manager-get-view',
  ]

  assert.deepEqual(sortBranchNames(branches), [
    'feat/PD-1689-1-saved-view-manager-foundations',
    'feat/PD-1689-2-saved-view-manager-list-views',
    'feat/PD-1689-4-saved-view-manager-get-view',
    'feat/PD-1689-9-saved-view-manager-reassign-view-owner',
    'feat/PD-1689-10-saved-view-manager-delete-view',
    'main',
  ])
})