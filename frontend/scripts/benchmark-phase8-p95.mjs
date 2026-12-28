/**
 * Plan 02 Phase 8 (B10) P95 performance benchmark harness.
 * Separates cold-start from warm latency for:
 *   - Catalog search API (warm target: <= 800 ms)
 *   - Client autocomplete (target: <= 150 ms)
 *   - Client filtering (target: <= 200 ms)
 * Evaluates 500 / 2,000 place scale thresholds and writes raw JSON strictly under .local/.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { performance } from 'node:perf_hooks';
import {
  filterPlacesByLocation,
  searchLocationSuggestions,
} from '../src/shared/location/locationSearch.ts';

const THRESHOLDS = {
  apiWarmP95Ms: 800,
  autocompleteP95Ms: 150,
  filterP95Ms: 200,
  scaleLoadByProvince: 500,
  scaleServerSideFilter: 2000,
};

function percentile(values, p) {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return Number(sorted[idx].toFixed(2));
}

function summarize(values) {
  return {
    samples: values.length,
    p50_ms: percentile(values, 50),
    p95_ms: percentile(values, 95),
    max_ms: Number(Math.max(0, ...values).toFixed(2)),
  };
}

function buildSyntheticDataset(placeCount = 260) {
  const geographicUnits = [
    { id: 'vn', level: 'COUNTRY', code: 'VN', name: 'Việt Nam', parent_id: null, status: 'ACTIVE', aliases: [] },
    { id: 'ct', level: 'PROVINCE', code: '92', name: 'Cần Thơ', parent_id: 'vn', status: 'ACTIVE', aliases: ['Hậu Giang', 'Sóc Trăng'] },
    { id: 'ag', level: 'PROVINCE', code: '91', name: 'An Giang', parent_id: 'vn', status: 'ACTIVE', aliases: ['Kiên Giang'] },
    { id: 'ct-nk', level: 'WARD', code: '92-NK', name: 'Phường Ninh Kiều', parent_id: 'ct', status: 'ACTIVE', aliases: [] },
    { id: 'ct-st', level: 'WARD', code: '92-ST', name: 'Phường Sóc Trăng', parent_id: 'ct', status: 'ACTIVE', aliases: [] },
    { id: 'ag-pq', level: 'WARD', code: '91-PQ', name: 'Đặc khu Phú Quốc', parent_id: 'ag', status: 'ACTIVE', aliases: [] },
  ];
  const destinations = [
    { destination_id: 'd-nk', name: 'Ninh Kiều', status: 'ACTIVE', geographic_unit_ids: ['ct-nk'], aliases: [] },
    { destination_id: 'd-st', name: 'Sóc Trăng', status: 'ACTIVE', geographic_unit_ids: ['ct-st'], aliases: [] },
    { destination_id: 'd-pq', name: 'Phú Quốc', status: 'ACTIVE', geographic_unit_ids: ['ag-pq'], aliases: [] },
  ];
  const places = Array.from({ length: placeCount }, (_, i) => {
    const isCt = i % 2 === 0;
    const isSt = isCt && i % 4 === 0;
    return {
      place_id: `syn-${i}`,
      name: isCt ? `Điểm Cần Thơ ${i}` : `Điểm An Giang ${i}`,
      address: isCt ? 'Ninh Kiều, Cần Thơ' : 'Phú Quốc, An Giang',
      geographic_unit_id: isSt ? 'ct-st' : isCt ? 'ct-nk' : 'ag-pq',
      destination_ids: [isSt ? 'd-st' : isCt ? 'd-nk' : 'd-pq'],
      price_min: (i % 5) * 50000,
      price_max: ((i % 5) + 1) * 50000,
    };
  });
  return { geographicUnits, destinations, places };
}

async function run() {
  const args = process.argv.slice(2);
  const dryRun = args.includes('--dry-run');
  const gatewayArgIdx = args.indexOf('--gateway');
  const gateway = gatewayArgIdx >= 0 ? args[gatewayArgIdx + 1]?.replace(/\/$/, '') : '';
  const queries = ['soc trang', 'hau giang', 'kien giang', 'phu quoc', 'ninh kieu', 'diem'];
  const dataset = buildSyntheticDataset(260);

  const apiColdMs = [];
  const apiWarmMs = [];
  if (!dryRun && gateway) {
    const coldUrl = `${gateway}/api/catalog/api/v1/places?limit=50`;
    const t0 = performance.now();
    const coldRes = await fetch(coldUrl);
    if (!coldRes.ok) {
      throw new Error(`Cold-start API request failed: ${coldRes.status} ${coldRes.statusText} (${coldUrl})`);
    }
    await coldRes.text();
    apiColdMs.push(Number((performance.now() - t0).toFixed(2)));
    for (let i = 0; i < 10; i++) {
      const q = queries[i % queries.length];
      const warmUrl = `${gateway}/api/catalog/api/v1/places?q=${encodeURIComponent(q)}&limit=50`;
      const ts = performance.now();
      const res = await fetch(warmUrl);
      if (!res.ok) {
        throw new Error(`Warm API request failed: ${res.status} ${res.statusText} (${warmUrl})`);
      }
      await res.text();
      apiWarmMs.push(Number((performance.now() - ts).toFixed(2)));
    }
  } else {
    // Dry-run synthetic timing (never reported as production SLA evidence)
    apiColdMs.push(0);
    for (let i = 0; i < 5; i++) apiWarmMs.push(1);
  }

  const autocompleteMs = [];
  const filterMs = [];
  for (let round = 0; round < 10; round++) {
    for (const q of queries) {
      const t0 = performance.now();
      searchLocationSuggestions(q, {
        geographicUnits: dataset.geographicUnits,
        destinations: dataset.destinations,
        places: dataset.places,
        locale: 'vi',
      });
      autocompleteMs.push(Number((performance.now() - t0).toFixed(2)));
    }
    const f0 = performance.now();
    filterPlacesByLocation(dataset.places, { geographicUnitId: 'ct', destinationId: 'd-st' }, dataset.geographicUnits);
    filterMs.push(Number((performance.now() - f0).toFixed(2)));
  }

  const totalPlaces = dataset.places.length;
  const strategy =
    totalPlaces > THRESHOLDS.scaleServerSideFilter
      ? 'SERVER_SIDE_FILTER_REQUIRED'
      : totalPlaces > THRESHOLDS.scaleLoadByProvince
        ? 'LOAD_BY_PROVINCE_RECOMMENDED'
        : 'CLIENT_FILTER_OK';

  const report = {
    mode: dryRun || !gateway ? 'dry-run-synthetic' : 'live-gateway',
    timestamp: new Date().toISOString(),
    total_places_evaluated: totalPlaces,
    scale_strategy: strategy,
    thresholds: THRESHOLDS,
    cold_start: summarize(apiColdMs),
    api_warm: summarize(apiWarmMs),
    autocomplete: summarize(autocompleteMs),
    client_filter: summarize(filterMs),
  };

  const outDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '.local');
  fs.mkdirSync(outDir, { recursive: true });
  const outPath = path.join(outDir, 'phase8-b10-benchmark.json');
  fs.writeFileSync(outPath, JSON.stringify(report, null, 2));

  console.log(JSON.stringify(report, null, 2));
  if (report.autocomplete.p95_ms > THRESHOLDS.autocompleteP95Ms) {
    throw new Error(`Autocomplete P95 ${report.autocomplete.p95_ms}ms > ${THRESHOLDS.autocompleteP95Ms}ms`);
  }
  if (report.client_filter.p95_ms > THRESHOLDS.filterP95Ms) {
    throw new Error(`Filter P95 ${report.client_filter.p95_ms}ms > ${THRESHOLDS.filterP95Ms}ms`);
  }
  if (report.mode === 'live-gateway' && report.api_warm.p95_ms > THRESHOLDS.apiWarmP95Ms) {
    throw new Error(`Warm API P95 ${report.api_warm.p95_ms}ms > ${THRESHOLDS.apiWarmP95Ms}ms`);
  }
}

run().catch(err => {
  console.error(err);
  process.exit(1);
});
