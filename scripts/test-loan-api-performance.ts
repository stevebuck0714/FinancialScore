import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';

const route = readFileSync(path.join(process.cwd(), 'app', 'api', 'operations', 'loans', 'route.ts'), 'utf8');
const tab = readFileSync(path.join(process.cwd(), 'app', 'components', 'operations', 'LoansTab.tsx'), 'utf8');

// Migrations create these tables; the interactive read path must not issue DDL.
assert.ok(!route.includes('CREATE TABLE IF NOT EXISTS'), 'loan GET path must not run schema DDL');
assert.ok(!route.includes('ALTER TABLE "LoanInstrumentTerm"'), 'loan GET path must not alter schema');
assert.ok(route.includes('LOAN_ACTIVITY_CACHE_TTL_MS'), 'loan cache must use a bounded freshness window');
assert.ok(!route.includes('loadLatestLoanSourceUpdatedAt'), 'loan cache reads must not scan every source table');
assert.ok((route.match(/LIMIT 25/g) || []).length >= 2, 'raw Infor activity scans must be bounded');
assert.ok(route.includes('DETAIL_ACTIVITY_QUERY_LIMIT = 2400'), 'GL activity is bounded for interactive schedules');

// Closed-instrument visibility is a client-side filter and must not reload the API.
assert.ok(tab.includes('}, [selectedCompanyId]);'), 'loan load callback must not depend on the closed-instrument filter');
assert.ok(!tab.includes('await loadLoans(true);'), 'saving terms must not immediately rebuild all loan activity');

console.log('Loan API performance regression tests passed.');
