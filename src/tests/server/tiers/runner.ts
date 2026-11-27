/**
 * Opaque-Box E2E & Server Test Runner
 * Orchestrates test execution across Tiers 1 through 4
 */

import { execSync } from 'child_process';
import path from 'path';

interface TierDefinition {
  tier: number;
  name: string;
  file: string;
  description: string;
}

const TIERS: TierDefinition[] = [
  {
    tier: 1,
    name: 'Sanity & Contract Tests',
    file: 'src/tests/server/tiers/tier1-contracts.test.ts',
    description: 'Validates basic signatures, contracts, and fail-closed security invariants',
  },
  {
    tier: 2,
    name: 'Boundary & Adversarial Tests',
    file: 'src/tests/server/tiers/tier2-boundary.test.ts',
    description: 'Tests injection vectors, chunking thresholds, tampered ciphertexts, timing boundaries',
  },
  {
    tier: 3,
    name: 'Pairwise & Integration Tests',
    file: 'src/tests/server/tiers/tier3-pairwise.test.ts',
    description: 'Multi-subsystem interactions (Auth + RateLimiter, Session + Proxy, Share + Expiry, Re-encryption)',
  },
  {
    tier: 4,
    name: 'Realistic Application Scenarios',
    file: 'src/tests/server/tiers/tier4-scenarios.test.ts',
    description: 'Full end-to-end user journeys (Onboarding, Auth Bridge, Data Sync, Shares, Migration Dry-Run)',
  },
];

export function runTier(tierNumber?: number): void {
  const targetTiers = tierNumber
    ? TIERS.filter((t) => t.tier === tierNumber)
    : TIERS;

  if (targetTiers.length === 0) {
    console.error(`Unknown tier: ${tierNumber}. Permitted values: 1, 2, 3, 4.`);
    process.exit(1);
  }

  console.log('='.repeat(70));
  console.log(` FREELANCE-FLOW CLOUDFLARE D1 TEST RUNNER`);
  console.log('='.repeat(70));

  for (const t of targetTiers) {
    console.log(`\n▶ Running Tier ${t.tier}: ${t.name}`);
    console.log(`  File: ${t.file}`);
    console.log(`  ${t.description}`);

    try {
      execSync(`npx vitest run ${t.file}`, { stdio: 'inherit' });
      console.log(`✔ Tier ${t.tier} passed successfully.\n`);
    } catch (err) {
      console.error(`✖ Tier ${t.tier} failed.`);
      process.exit(1);
    }
  }

  console.log('='.repeat(70));
  console.log(' ALL REQUESTED TEST TIERS PASSED 100%');
  console.log('='.repeat(70));
}

// Allow direct execution: npx tsx src/tests/server/tiers/runner.ts [tierNumber]
if (require.main === module) {
  const arg = process.argv[2];
  const tierArg = arg ? parseInt(arg, 10) : undefined;
  runTier(tierArg);
}
