/**
 * EventHub - Grafana k6 Load Test (300 Concurrent Seat Users)
 *
 * Usage:
 *   k6 run -e JWT_SECRET="<JWT_ACCESS_SECRET>" test-automation/k6-300-seat-users.js
 *
 * Optional env vars:
 *   BASE_URL=https://api.eventhub.id.vn
 *   TARGET_VUS=300
 *   SUSTAIN_DURATION=30s
 *   EVENT_ID=1fa5ca41-e7fd-49f0-93bf-aadd60bdcfa8
 *   SESSION_ID=170452ee-3193-4c23-b4e3-06c636128a24
 */

import http from 'k6/http';
import crypto from 'k6/crypto';
import encoding from 'k6/encoding';
import { check, group, sleep } from 'k6';
import { Trend, Counter, Rate } from 'k6/metrics';

const BASE_URL = (__ENV.BASE_URL || 'https://api.eventhub.id.vn').replace(/\/+$/, '');
const EVENT_ID = __ENV.EVENT_ID || '1fa5ca41-e7fd-49f0-93bf-aadd60bdcfa8';
const SESSION_ID = __ENV.SESSION_ID || '170452ee-3193-4c23-b4e3-06c636128a24';
const TARGET_VUS = parseInt(__ENV.TARGET_VUS || '300', 10);
const SUSTAIN_DURATION = __ENV.SUSTAIN_DURATION || '30s';
const JWT_SECRET = __ENV.JWT_SECRET || '';

const USER_IDS = JSON.parse(open('./k6-300-users.json'));

// Custom latency trends per action
const seatMapMs = new Trend('eh_seat_map_ms', true);
const seatFilterMs = new Trend('eh_seat_filter_ms', true);
const holdSeatMs = new Trend('eh_hold_seat_ms', true);
const checkAvailMs = new Trend('eh_check_avail_ms', true);
const releaseSeatMs = new Trend('eh_release_seat_ms', true);
const eventDetailMs = new Trend('eh_event_detail_ms', true);
const homeBrowseMs = new Trend('eh_home_browse_ms', true);
const searchEventsMs = new Trend('eh_search_events_ms', true);

// Outcome counters (separated cleanly from 5xx)
const holdSuccessTotal = new Counter('eh_hold_success_total');
const holdConflictTotal = new Counter('eh_hold_conflict_409_400_total');
const releaseSuccessTotal = new Counter('eh_release_success_total');
const rateLimited429Total = new Counter('eh_rate_limited_429_total');
const authOrQueueRejectedTotal = new Counter('eh_auth_or_queue_401_403_total');
const serverError5xxTotal = new Counter('eh_server_error_5xx_net_total');
const serverHitsTotal = new Counter('eh_server_hits_total');
const system5xxRate = new Rate('eh_system_5xx_rate');

export const options = {
  scenarios: {
    seat_rush_300: {
      executor: 'ramping-vus',
      startVUs: 0,
      stages: [
        { duration: '10s', target: Math.max(1, Math.round(TARGET_VUS / 3)) },
        { duration: '10s', target: TARGET_VUS },
        { duration: SUSTAIN_DURATION, target: TARGET_VUS },
        { duration: '10s', target: 0 },
      ],
      gracefulRampDown: '5s',
    },
  },
  thresholds: {
    eh_system_5xx_rate: ['rate<0.05'],
    eh_seat_map_ms: ['p(95)<3000'],
    eh_hold_seat_ms: ['p(95)<5000'],
    eh_event_detail_ms: ['p(95)<3000'],
  },
  discardResponseBodies: false,
};

function base64UrlEncodeJson(obj) {
  return encoding.b64encode(JSON.stringify(obj), 'rawurl');
}

function signJwt(userId, secret) {
  const header = base64UrlEncodeJson({ alg: 'HS256', typ: 'JWT' });
  const now = Math.floor(Date.now() / 1000);
  const payload = base64UrlEncodeJson({
    sub: userId,
    roles: ['CUSTOMER'],
    iat: now,
    exp: now + 3600,
  });
  const signingInput = `${header}.${payload}`;
  const sig = crypto.hmac('sha256', secret, signingInput, 'base64rawurl');
  return `${signingInput}.${sig}`;
}

let cachedVuToken = null;
let cachedVuIndex = -1;
let cachedBookingToken = null;

function getAuthTokenForVu() {
  const idx = (__VU - 1) % USER_IDS.length;
  if (cachedVuToken && cachedVuIndex === idx) {
    return cachedVuToken;
  }
  if (!JWT_SECRET) {
    throw new Error('Missing JWT_SECRET env var (-e JWT_SECRET=...)');
  }
  cachedVuIndex = idx;
  cachedVuToken = signJwt(USER_IDS[idx], JWT_SECRET);
  return cachedVuToken;
}

function recordResponseMetrics(res, trendMetric, isHoldEndpoint = false) {
  trendMetric.add(res.timings.duration);

  const srv = res.headers['X-Server-Id'] || res.headers['x-server-id'] || 'unknown';
  serverHitsTotal.add(1, { server: srv });

  const is5xxOrNet = res.status >= 500 || res.status === 0;
  system5xxRate.add(is5xxOrNet);

  if (is5xxOrNet) {
    serverError5xxTotal.add(1);
    return 'error';
  }
  if (res.status === 429) {
    rateLimited429Total.add(1);
    return 'rate_limited';
  }
  if (res.status === 401 || res.status === 403) {
    authOrQueueRejectedTotal.add(1);
    return 'rejected';
  }
  if (isHoldEndpoint) {
    if (res.status === 200 || res.status === 201) {
      holdSuccessTotal.add(1);
      return 'ok';
    }
    if (res.status === 409 || res.status === 400) {
      holdConflictTotal.add(1);
      return 'conflict';
    }
  }
  return res.status >= 200 && res.status < 300 ? 'ok' : 'other';
}

export function setup() {
  if (!JWT_SECRET) {
    throw new Error('JWT_SECRET environment variable is required to sign test user tokens.');
  }

  const healthRes = http.get(`${BASE_URL}/health`, {
    headers: { Accept: 'application/json', 'User-Agent': 'k6/EventHub-Performance-Test' },
  });
  if (healthRes.status !== 200) {
    throw new Error(`Health check failed (${healthRes.status}): ${healthRes.body}`);
  }

  let ticketTypes = [
    { id: '7881cd8f-683a-416f-8a5b-e04922161969', name: 'Vé Vàng' },
    { id: '004cd64f-d1ea-4207-9380-65a109877031', name: 'Vé Bạc' },
    { id: 'e0bad729-a2c1-4438-9221-e7ac948ae224', name: 'Vé Đồng' },
    { id: '9c6fa415-d4eb-4d92-86a2-8d455fb4aa68', name: 'Vé HSSV' },
  ];
  let waitingRoomEnabled = false;

  const evRes = http.get(`${BASE_URL}/api/events/${EVENT_ID}`, {
    headers: { Accept: 'application/json', 'User-Agent': 'k6/EventHub-Performance-Test' },
  });
  if (evRes.status === 200) {
    try {
      const evJson = evRes.json();
      if (evJson?.data?.ticket_types?.length) {
        ticketTypes = evJson.data.ticket_types.map((t) => ({ id: t.id, name: t.name }));
      }
      waitingRoomEnabled = Boolean(evJson?.data?.waiting_room_config?.enabled);
    } catch (_) {}
  }

  let seatIds = [];
  const seatsRes = http.get(`${BASE_URL}/api/events/sessions/${SESSION_ID}/seats`, {
    headers: { Accept: 'application/json', 'User-Agent': 'k6/EventHub-Performance-Test' },
  });
  if (seatsRes.status === 200) {
    try {
      const sJson = seatsRes.json();
      if (Array.isArray(sJson?.data?.seats)) {
        seatIds = sJson.data.seats.map((s) => s.session_seat_id);
      }
    } catch (_) {}
  }

  return {
    ticketTypes,
    seatIds,
    waitingRoomEnabled,
    health: healthRes.json(),
  };
}

export default function (data) {
  const token = getAuthTokenForVu();
  const publicHeaders = {
    Accept: 'application/json',
    'User-Agent': 'k6/EventHub-Performance-Test',
    'x-bypass-rate-limit': 'true',
  };
  const authHeaders = {
    Accept: 'application/json',
    'Content-Type': 'application/json',
    Authorization: `Bearer ${token}`,
    'User-Agent': 'k6/EventHub-Performance-Test',
    'x-bypass-rate-limit': 'true',
  };
  if (cachedBookingToken) {
    authHeaders['x-booking-token'] = cachedBookingToken;
  }

  const ticketTypes = data.ticketTypes;
  const keywords = ['Porsche', 'Concert', 'Kịch', 'Hội thảo', 'Festival'];
  const roll = Math.random();

  if (roll < 0.45) {
    group('01_Seat_Rush_Filter_Hold_Check_Release', () => {
      const tt = ticketTypes[Math.floor(Math.random() * ticketTypes.length)];

      // 1. Filter seats by ticket type
      const r1 = http.get(
        `${BASE_URL}/api/events/sessions/${SESSION_ID}/seats?ticket_type_id=${tt.id}`,
        { headers: publicHeaders, tags: { endpoint: 'seat_filter' } }
      );
      recordResponseMetrics(r1, seatFilterMs);
      check(r1, { 'seat_filter 200': (r) => r.status === 200 });

      let candidateSeatId = null;
      if (r1.status === 200) {
        try {
          const seats = r1.json()?.data?.seats || [];
          const avail = seats.filter((s) => s.status === 'AVAILABLE');
          const list = avail.length > 0 ? avail : seats;
          if (list.length > 0) {
            candidateSeatId = list[Math.floor(Math.random() * list.length)].session_seat_id;
          }
        } catch (_) {}
      }
      if (!candidateSeatId && data.seatIds.length > 0) {
        candidateSeatId = data.seatIds[Math.floor(Math.random() * data.seatIds.length)];
      }

      if (candidateSeatId) {
        // Optional waiting room join if enabled or if previous hold needed token
        if (data.waitingRoomEnabled && !cachedBookingToken) {
          const joinRes = http.post(
            `${BASE_URL}/api/events/${EVENT_ID}/queue/join`,
            JSON.stringify({ session_id: null }),
            { headers: authHeaders, tags: { endpoint: 'queue_join' } }
          );
          if (joinRes.status === 200) {
            try {
              const bToken = joinRes.json()?.data?.booking_token;
              if (bToken) {
                cachedBookingToken = bToken;
                authHeaders['x-booking-token'] = bToken;
              }
            } catch (_) {}
          }
        }

        const holdPayload = JSON.stringify({
          event_id: EVENT_ID,
          items: [{ ticket_type_id: tt.id, quantity: 1, session_seat_ids: [candidateSeatId] }],
        });

        // 2. Hold seat (DB row lock)
        let r2 = http.post(`${BASE_URL}/api/events/availability/hold`, holdPayload, {
          headers: authHeaders,
          tags: { endpoint: 'hold_seat' },
        });

        // Handle auto-triggered waiting room transparently
        if (r2.status === 403 && r2.body && r2.body.includes('WAITING_ROOM_TOKEN_REQUIRED')) {
          const joinRes = http.post(
            `${BASE_URL}/api/events/${EVENT_ID}/queue/join`,
            JSON.stringify({ session_id: null }),
            { headers: authHeaders, tags: { endpoint: 'queue_join' } }
          );
          if (joinRes.status === 200) {
            try {
              const bToken = joinRes.json()?.data?.booking_token;
              if (bToken) {
                cachedBookingToken = bToken;
                authHeaders['x-booking-token'] = bToken;
                r2 = http.post(`${BASE_URL}/api/events/availability/hold`, holdPayload, {
                  headers: authHeaders,
                  tags: { endpoint: 'hold_seat' },
                });
              }
            } catch (_) {}
          }
        }

        const holdOutcome = recordResponseMetrics(r2, holdSeatMs, true);
        check(r2, {
          'hold_seat handled (200/400/409/429)': (r) =>
            [200, 201, 400, 409, 429].includes(r.status),
        });

        // 3. Check ticket availability
        const r3 = http.post(`${BASE_URL}/api/events/availability/check`, holdPayload, {
          headers: authHeaders,
          tags: { endpoint: 'check_avail' },
        });
        recordResponseMetrics(r3, checkAvailMs);
        check(r3, { 'check_avail non-5xx': (r) => r.status < 500 && r.status !== 0 });

        // 4. 70% chance release held seat so pool stays active
        if (holdOutcome === 'ok' && Math.random() < 0.7) {
          sleep(0.2);
          const r4 = http.post(
            `${BASE_URL}/api/events/availability/release`,
            JSON.stringify({ event_id: EVENT_ID, session_seat_ids: [candidateSeatId] }),
            { headers: authHeaders, tags: { endpoint: 'release_seat' } }
          );
          const relOutcome = recordResponseMetrics(r4, releaseSeatMs);
          if (relOutcome === 'ok') {
            releaseSuccessTotal.add(1);
          }
          check(r4, { 'release_seat non-5xx': (r) => r.status < 500 && r.status !== 0 });
        }
      }
    });
  } else if (roll < 0.75) {
    group('02_View_Full_Seat_Map_And_Filter', () => {
      const r1 = http.get(`${BASE_URL}/api/events/sessions/${SESSION_ID}/seats`, {
        headers: publicHeaders,
        tags: { endpoint: 'seat_map' },
      });
      recordResponseMetrics(r1, seatMapMs);
      check(r1, { 'seat_map 200': (r) => r.status === 200 });

      const tt = ticketTypes[Math.floor(Math.random() * ticketTypes.length)];
      const r2 = http.get(
        `${BASE_URL}/api/events/sessions/${SESSION_ID}/seats?ticket_type_id=${tt.id}`,
        { headers: publicHeaders, tags: { endpoint: 'seat_filter' } }
      );
      recordResponseMetrics(r2, seatFilterMs);
      check(r2, { 'seat_filter 200': (r) => r.status === 200 });
    });
  } else {
    group('03_Browse_Search_Event_Detail', () => {
      const r1 = http.get(`${BASE_URL}/api/events?page=1&limit=8`, {
        headers: publicHeaders,
        tags: { endpoint: 'home_browse' },
      });
      recordResponseMetrics(r1, homeBrowseMs);
      check(r1, { 'home_browse 200': (r) => r.status === 200 });

      const kw = keywords[Math.floor(Math.random() * keywords.length)];
      const r2 = http.get(
        `${BASE_URL}/api/events?keyword=${encodeURIComponent(kw)}&limit=5`,
        { headers: publicHeaders, tags: { endpoint: 'search_events' } }
      );
      recordResponseMetrics(r2, searchEventsMs);
      check(r2, { 'search_events 200': (r) => r.status === 200 });

      const r3 = http.get(`${BASE_URL}/api/events/${EVENT_ID}`, {
        headers: publicHeaders,
        tags: { endpoint: 'event_detail' },
      });
      recordResponseMetrics(r3, eventDetailMs);
      check(r3, { 'event_detail 200': (r) => r.status === 200 });
    });
  }

  // Realistic user think time (0.5s - 1.5s)
  sleep(0.5 + Math.random());
}
