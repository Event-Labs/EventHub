/**
 * EventHub Comprehensive Client Automation Test Suite (Non-AI)
 * End-to-end integration across all 10 system modules from small to large
 */

require('dotenv').config({ path: 'd:/FPTU/Capstone/EventHub/backend/.env' });
const axios = require('axios');
const db = require('../src/infrastructure/database/db.client');
const authService = require('../src/modules/auth/auth.service');

const API = 'http://localhost:3000/api';

const testResults = [];
let passCount = 0;
let failCount = 0;

function assert(moduleName, testName, condition, details = '', fullErr = null) {
  if (condition) {
    passCount++;
    console.log(`  [PASS] ${testName} ${details ? '– ' + details : ''}`);
    testResults.push({ module: moduleName, test: testName, status: 'PASS', details });
  } else {
    failCount++;
    console.error(`  [FAIL] ${testName} -> ${details} ${fullErr ? JSON.stringify(fullErr) : ''}`);
    testResults.push({ module: moduleName, test: testName, status: 'FAIL', details });
  }
}

async function run() {
  console.log('======================================================================');
  console.log('     EVENTHUB FULL CLIENT AUTOMATION TEST SUITE (ALL NON-AI)          ');
  console.log('======================================================================');
  console.log(`Backend API: ${API}`);
  console.log(`Started at:  ${new Date().toISOString()}\n`);

  const runTag = Date.now().toString().slice(-6);
  const password = 'TestPass@12345';
  const hashedPassword = await authService.hashPassword(password);

  const emails = {
    admin: `sys_admin_${runTag}@example.com`,
    org: `sys_org_${runTag}@example.com`,
    cust: `sys_cust_${runTag}@example.com`,
    staff: `sys_staff_${runTag}@example.com`,
    applicant: `sys_apply_${runTag}@example.com`,
  };

  const tokens = {};
  const userIds = {};
  let orgId = null;
  let venueId = null;
  let seatMapId = null;
  let eventId = null;
  let sessionId = null;
  let freeTicketTypeId = null;
  let paidTicketTypeId = null;
  let ticketId = null;
  let ticketCode = null;
  let orderId = null;
  let promoId = null;
  let promoCode = `PROMO${runTag}`;
  let categoryId = null;
  let invitationId = null;

  try {
    // -----------------------------------------------------------------------
    // MODULE 1: AUTHENTICATION, REGISTRATION & USER ACCOUNTS
    // -----------------------------------------------------------------------
    console.log('--- MODULE 1: AUTHENTICATION & USER MANAGEMENT ---');

    // 1.1 Customer Registration API
    try {
      const reg = await axios.post(`${API}/auth/register`, {
        full_name: `Sys Customer ${runTag}`,
        email: emails.cust,
        password,
        phone: '0901234567',
      });
      assert('Module 1', '1.1 Public Customer Registration', reg.data.success);
    } catch (e) {
      assert('Module 1', '1.1 Public Customer Registration', false, e.response?.data?.message || e.message);
    }

    // 1.2 Verification and Account Activation in DB
    const rolesRes = await db.query("SELECT id, name FROM roles");
    const roleMap = Object.fromEntries(rolesRes.rows.map(r => [r.name, r.id]));

    // Seed Verified Customer
    const custIns = await db.query(
      `INSERT INTO users (email, password_hash, full_name, phone, email_verified, status, password_changed_at)
       VALUES ($1, $2, $3, $4, true, 'ACTIVE', now() - interval '1 hour')
       ON CONFLICT (email) DO UPDATE SET email_verified = true, status = 'ACTIVE', password_changed_at = now() - interval '1 hour'
       RETURNING id`,
      [emails.cust, hashedPassword, `Sys Customer ${runTag}`, '0901234567']
    );
    userIds.cust = custIns.rows[0].id;
    await db.query("INSERT INTO user_roles (user_id, role_id) VALUES ($1, $2) ON CONFLICT DO NOTHING", [userIds.cust, roleMap['CUSTOMER']]);

    // 1.3 Customer Login via API
    try {
      const loginRes = await axios.post(`${API}/auth/login`, {
        email: emails.cust,
        password,
      });
      tokens.cust = loginRes.data.data.accessToken;
      assert('Module 1', '1.2 Customer Login & JWT Issuance', Boolean(tokens.cust));
    } catch (e) {
      assert('Module 1', '1.2 Customer Login & JWT Issuance', false, e.response?.data?.message || e.message);
    }

    // 1.4 Get Profile (/api/users/me)
    try {
      const meRes = await axios.get(`${API}/users/me`, {
        headers: { Authorization: `Bearer ${tokens.cust}` },
      });
      assert('Module 1', '1.3 Get Customer Profile (/api/users/me)', meRes.data.data?.email === emails.cust);
    } catch (e) {
      assert('Module 1', '1.3 Get Customer Profile (/api/users/me)', false, e.response?.data?.message || e.message);
    }

    // 1.5 Update Profile (/api/users/me)
    try {
      const updRes = await axios.patch(`${API}/users/me`, {
        full_name: `Sys Customer Updated ${runTag}`,
      }, {
        headers: { Authorization: `Bearer ${tokens.cust}` },
      });
      assert('Module 1', '1.4 Update User Profile Details', updRes.data.data?.full_name?.includes('Updated'));
    } catch (e) {
      assert('Module 1', '1.4 Update User Profile Details', false, e.response?.data?.message || e.message);
    }

    // 1.6 User Security Status (/api/users/me/security-status)
    try {
      const secRes = await axios.get(`${API}/users/me/security-status`, {
        headers: { Authorization: `Bearer ${tokens.cust}` },
      });
      assert('Module 1', '1.5 Get Account Security Status', secRes.data.success);
    } catch (e) {
      assert('Module 1', '1.5 Get Account Security Status', false, e.response?.data?.message || e.message);
    }

    // Seed Admin, Organizer, Staff & Applicant in DB
    const adminIns = await db.query(
      `INSERT INTO users (email, password_hash, full_name, phone, email_verified, status, password_changed_at)
       VALUES ($1, $2, $3, $4, true, 'ACTIVE', now() - interval '1 hour') RETURNING id`,
      [emails.admin, hashedPassword, `Sys Admin ${runTag}`, '0909990001']
    );
    userIds.admin = adminIns.rows[0].id;
    await db.query("INSERT INTO user_roles (user_id, role_id) VALUES ($1, $2)", [userIds.admin, roleMap['ADMIN']]);

    const orgIns = await db.query(
      `INSERT INTO users (email, password_hash, full_name, phone, email_verified, status, password_changed_at)
       VALUES ($1, $2, $3, $4, true, 'ACTIVE', now() - interval '1 hour') RETURNING id`,
      [emails.org, hashedPassword, `Sys Org ${runTag}`, '0909990002']
    );
    userIds.org = orgIns.rows[0].id;
    await db.query("INSERT INTO user_roles (user_id, role_id) VALUES ($1, $2)", [userIds.org, roleMap['ORGANIZER']]);

    const orgProfile = await db.query(
      `INSERT INTO organizers (user_id, organization_name, business_email, status, request_type)
       VALUES ($1, $2, $3, 'ACTIVE', 'INDIVIDUAL') RETURNING id`,
      [userIds.org, `Sys Org Company ${runTag}`, emails.org]
    );
    orgId = orgProfile.rows[0].id;

    // Attach Chuyen Nghiep plan
    const planRow = await db.query("SELECT id FROM subscriptions WHERE name = 'Chuyên Nghiệp' LIMIT 1");
    if (planRow.rows[0]) {
      await db.query(`
        INSERT INTO organizer_subscriptions (organizer_id, subscription_id, start_date, end_date, status)
        VALUES ($1, $2, now() - interval '1 day', now() + interval '30 days', 'ACTIVE')
      `, [orgId, planRow.rows[0].id]);
    }

    // Configure mock PayOS payment channel for Organizer
    await db.query(`
      INSERT INTO organizer_payment_channels (
        organizer_id, provider, client_id, api_key_encrypted, checksum_key_encrypted,
        bank_name, bank_account_number, bank_account_holder, status, is_default
      ) VALUES ($1, 'PAYOS', 'mock_client_id', 'mock_api_key', 'mock_checksum', 'MBBank', '9999999999', 'SYS ORG', 'ACTIVE', true)
      ON CONFLICT DO NOTHING
    `, [orgId]);

    const staffIns = await db.query(
      `INSERT INTO users (email, password_hash, full_name, phone, email_verified, status, password_changed_at)
       VALUES ($1, $2, $3, $4, true, 'ACTIVE', now() - interval '1 hour') RETURNING id`,
      [emails.staff, hashedPassword, `Sys Staff ${runTag}`, '0909990003']
    );
    userIds.staff = staffIns.rows[0].id;
    await db.query("INSERT INTO user_roles (user_id, role_id) VALUES ($1, $2)", [userIds.staff, roleMap['CUSTOMER']]);

    const applyIns = await db.query(
      `INSERT INTO users (email, password_hash, full_name, phone, email_verified, status, password_changed_at)
       VALUES ($1, $2, $3, $4, true, 'ACTIVE', now() - interval '1 hour') RETURNING id`,
      [emails.applicant, hashedPassword, `Sys Applicant ${runTag}`, '0909990004']
    );
    userIds.applicant = applyIns.rows[0].id;
    await db.query("INSERT INTO user_roles (user_id, role_id) VALUES ($1, $2)", [userIds.applicant, roleMap['CUSTOMER']]);

    // Generate Admin token directly (Admin requires 2FA on public login)
    tokens.admin = await authService.generateAccessToken({ id: userIds.admin }, ['ADMIN']);

    // Login Org, Staff, Applicant via API
    const [lgOrg, lgStaff, lgApply] = await Promise.all([
      axios.post(`${API}/auth/login`, { email: emails.org, password }),
      axios.post(`${API}/auth/login`, { email: emails.staff, password }),
      axios.post(`${API}/auth/login`, { email: emails.applicant, password }),
    ]);
    tokens.org = lgOrg.data.data.accessToken;
    tokens.staff = lgStaff.data.data.accessToken;
    tokens.applicant = lgApply.data.data.accessToken;

    assert('Module 1', '1.6 Multi-Role Login & Token Generation', Boolean(tokens.admin && tokens.org && tokens.staff && tokens.applicant));

    // -----------------------------------------------------------------------
    // MODULE 2: PUBLIC EXPLORATION & POLICIES
    // -----------------------------------------------------------------------
    console.log('\n--- MODULE 2: PUBLIC EXPLORATION & POLICIES ---');

    try {
      const cats = await axios.get(`${API}/events/categories`);
      categoryId = cats.data.data?.[0]?.id;
      assert('Module 2', '2.1 Public Categories Discovery', cats.data.data?.length > 0, `${cats.data.data?.length} categories`);
    } catch (e) {
      assert('Module 2', '2.1 Public Categories Discovery', false, e.message);
    }

    try {
      const evs = await axios.get(`${API}/events?limit=5`);
      assert('Module 2', '2.2 Public Events Exploration', evs.data.success);
    } catch (e) {
      assert('Module 2', '2.2 Public Events Exploration', false, e.message);
    }

    try {
      const pol = await axios.get(`${API}/platform-policies?policy_type=SYSTEM_POLICY`);
      assert('Module 2', '2.3 Public System Policy Fetching', pol.data.success);
    } catch (e) {
      assert('Module 2', '2.3 Public System Policy Fetching', false, e.message);
    }

    // -----------------------------------------------------------------------
    // MODULE 5: ORGANIZER REGISTRATION & ADMIN REVIEW
    // -----------------------------------------------------------------------
    console.log('\n--- MODULE 5: ORGANIZER ONBOARDING & VERIFICATION ---');

    let applicantReqId = null;
    try {
      const appReq = await axios.post(`${API}/organizer-requests/me`, {
        request_type: 'INDIVIDUAL',
        organization_name: `Applicant Individual ${runTag}`,
        organization_description: 'An independent arts and music producer from Ho Chi Minh City.',
        business_phone: '0901234567',
        organization_avatar_url: 'https://res.cloudinary.com/dookztwec/image/upload/v1790565318/avatar.webp',
        individual_full_name: `APPLICANT INDIVIDUAL ${runTag}`.toUpperCase(),
        individual_identity_number: '079090001234',
        individual_id_front_url: 'https://res.cloudinary.com/dookztwec/image/upload/v1784620115/front.jpg',
        individual_id_back_url: 'https://res.cloudinary.com/dookztwec/image/upload/v1784620115/back.jpg',
        individual_selfie_url: 'https://res.cloudinary.com/dookztwec/image/upload/v1784620115/selfie.jpg',
        terms_accepted: true,
      }, {
        headers: { Authorization: `Bearer ${tokens.applicant}` },
      });
      applicantReqId = appReq.data.data?.id;
      assert('Module 5', '5.1 Customer Submit Organizer Application', Boolean(applicantReqId));
    } catch (e) {
      assert('Module 5', '5.1 Customer Submit Organizer Application', false, e.response?.data?.message || e.message);
    }

    if (applicantReqId) {
      try {
        const revReq = await axios.patch(`${API}/admin/organizer-requests/${applicantReqId}/review`, {
          status: 'APPROVED',
          review_note: 'Approved by full test suite',
        }, {
          headers: { Authorization: `Bearer ${tokens.admin}` },
        });
        assert('Module 5', '5.2 Admin Review & Approve Organizer Application', revReq.data.success);
      } catch (e) {
        assert('Module 5', '5.2 Admin Review & Approve Organizer Application', false, e.response?.data?.message || e.message);
      }
    }

    // -----------------------------------------------------------------------
    // MODULE 6: VENUES & SEAT MAPS (ORGANIZER)
    // -----------------------------------------------------------------------
    console.log('\n--- MODULE 6: VENUES & SEAT MAPS ---');

    try {
      const vRes = await axios.post(`${API}/organizer/venues`, {
        name: `Auditorium Center ${runTag}`,
        address_line: '123 Nguyen Hue',
        ward: 'Ben Nghe',
        district: 'Quan 1',
        city: 'Ho Chi Minh',
        latitude: 10.7769,
        longitude: 106.7009,
      }, {
        headers: { Authorization: `Bearer ${tokens.org}` },
      });
      venueId = vRes.data.data?.id;
      assert('Module 6', '6.1 Organizer Create Venue', Boolean(venueId));
    } catch (e) {
      assert('Module 6', '6.1 Organizer Create Venue', false, e.response?.data?.message || e.message);
    }

    if (venueId) {
      try {
        const smRes = await axios.post(`${API}/organizer/venues/${venueId}/seat-maps`, {
          name: `Standard Auditorium Map ${runTag}`,
          zones: [
            { name: 'Khu VIP', color: '#E6C17A' },
            { name: 'Khu Standard', color: '#3B82F6' },
          ],
          seats: [
            { row_label: 'A', seat_number: '1', zone_index: 0, x_position: 100, y_position: 100 },
            { row_label: 'A', seat_number: '2', zone_index: 0, x_position: 140, y_position: 100 },
            { row_label: 'B', seat_number: '1', zone_index: 1, x_position: 100, y_position: 160 },
            { row_label: 'B', seat_number: '2', zone_index: 1, x_position: 140, y_position: 160 },
          ],
        }, {
          headers: { Authorization: `Bearer ${tokens.org}` },
        });
        seatMapId = smRes.data.data?.id;
        assert('Module 6', '6.2 Organizer Create Seat Map with Zones', Boolean(seatMapId));
      } catch (e) {
        assert('Module 6', '6.2 Organizer Create Seat Map with Zones', false, e.response?.data?.message || e.message);
      }
    }

    // -----------------------------------------------------------------------
    // MODULE 7: EVENT LIFECYCLE (CREATION, APPROVAL, PUBLISH, PAUSE)
    // -----------------------------------------------------------------------
    console.log('\n--- MODULE 7: EVENT LIFECYCLE ---');

    try {
      const crEv = await axios.post(`${API}/organizer/events`, {
        title: `Sys Live Concert ${runTag}`,
        category_id: categoryId,
        format: 'OFFLINE',
        short_description: 'Test concert created by comprehensive automation suite',
        description: '<p>High quality acoustic performance in Ho Chi Minh City.</p>',
        thumbnail_url: 'https://res.cloudinary.com/dookztwec/image/upload/v1790565318/thumb.webp',
        banner_url: 'https://res.cloudinary.com/dookztwec/image/upload/v1790565319/banner.webp',
        refund_policy: {
          allow_refund: true,
          permit_files: [{ id: 'permit-1', url: 'https://res.cloudinary.com/dookztwec/permit.pdf', name: 'permit.pdf' }],
          refund_rules: [{ days_before: 1, refund_rate: 100 }],
        }
      }, {
        headers: { Authorization: `Bearer ${tokens.org}` },
      });
      eventId = crEv.data.data?.id;
      assert('Module 7', '7.1 Create Event Shell', Boolean(eventId));
    } catch (e) {
      assert('Module 7', '7.1 Create Event Shell', false, e.response?.data?.message || e.message);
    }

    // Add Session & Ticket Types
    if (eventId) {
      try {
        const targetDate = new Date(Date.now() + 5 * 86400000);
        const y = targetDate.getFullYear();
        const m = String(targetDate.getMonth() + 1).padStart(2, '0');
        const d = String(targetDate.getDate()).padStart(2, '0');
        const sessRes = await axios.post(`${API}/organizer/events/${eventId}/sessions`, {
          session_name: `Concert Session ${runTag}`,
          start_time: `${y}-${m}-${d}T09:00:00+07:00`,
          end_time: `${y}-${m}-${d}T12:00:00+07:00`,
          checkin_start_time: `${y}-${m}-${d}T08:00:00+07:00`,
          venue_id: venueId,
          seating_type: 'ASSIGNED',
          seat_map_id: seatMapId,
        }, {
          headers: { Authorization: `Bearer ${tokens.org}` },
        });
        sessionId = sessRes.data.data?.id;
        assert('Module 7', '7.2 Add Event Session with Seat Map', Boolean(sessionId));
      } catch (e) {
        assert('Module 7', '7.2 Add Event Session with Seat Map', false, e.response?.data?.message || e.message);
      }

      if (sessionId) {
        try {
          const freeTt = await axios.post(`${API}/organizer/events/${eventId}/sessions/${sessionId}/ticket-types`, {
            name: 'Community Pass',
            price: 0,
            quantity: 20,
            is_seated: false,
          }, { headers: { Authorization: `Bearer ${tokens.org}` } });

          const paidTt = await axios.post(`${API}/organizer/events/${eventId}/sessions/${sessionId}/ticket-types`, {
            name: 'VIP Seat Pass',
            price: 150000,
            quantity: 10,
            is_seated: true,
          }, { headers: { Authorization: `Bearer ${tokens.org}` } });

          freeTicketTypeId = freeTt.data.data?.id;
          paidTicketTypeId = paidTt.data.data?.id;
          assert('Module 7', '7.3 Configure Free & Seated Ticket Types', Boolean(freeTicketTypeId && paidTicketTypeId));
        } catch (e) {
          assert('Module 7', '7.3 Configure Free & Seated Ticket Types', false, e.response?.data?.message || e.message);
        }
      }

      // Submit Event
      try {
        const subEv = await axios.post(`${API}/organizer/events/${eventId}/submit`, {}, {
          headers: { Authorization: `Bearer ${tokens.org}` },
        });
        assert('Module 7', '7.4 Submit Event for Approval (Guard Validated)', subEv.data.success);
      } catch (e) {
        assert('Module 7', '7.4 Submit Event for Approval (Guard Validated)', false, e.response?.data?.message || e.message);
      }

      // Admin Review & Approve Event
      try {
        const revEv = await axios.patch(`${API}/admin/events/${eventId}/review`, {
          status: 'APPROVED',
          review_note: 'Approved by full test suite',
        }, {
          headers: { Authorization: `Bearer ${tokens.admin}` },
        });
        assert('Module 7', '7.5 Admin Review & Approve Event', revEv.data.success);
      } catch (e) {
        assert('Module 7', '7.5 Admin Review & Approve Event', false, e.response?.data?.message || e.message);
      }

      // Organizer Publish Event
      try {
        const pubEv = await axios.post(`${API}/organizer/events/${eventId}/publish`, {}, {
          headers: { Authorization: `Bearer ${tokens.org}` },
        });
        assert('Module 7', '7.6 Organizer Publish Event (ON_SALE)', pubEv.data.success);
      } catch (e) {
        assert('Module 7', '7.6 Organizer Publish Event (ON_SALE)', false, e.response?.data?.message || e.message);
      }

      // Pause & Resume Sales
      try {
        const pEv = await axios.post(`${API}/organizer/events/${eventId}/sales/pause`, { reason: 'Test pause' }, {
          headers: { Authorization: `Bearer ${tokens.org}` },
        });
        const rEv = await axios.post(`${API}/organizer/events/${eventId}/sales/resume`, {}, {
          headers: { Authorization: `Bearer ${tokens.org}` },
        });
        assert('Module 7', '7.7 Pause & Resume Event Ticket Sales', pEv.data.success && rEv.data.success);
      } catch (e) {
        assert('Module 7', '7.7 Pause & Resume Event Ticket Sales', false, e.response?.data?.message || e.message);
      }
    }

    // -----------------------------------------------------------------------
    // MODULE 8: PROMOTIONS & STAFF INVITATIONS
    // -----------------------------------------------------------------------
    console.log('\n--- MODULE 8: PROMOTIONS & STAFF INVITATIONS ---');

    try {
      const pRes = await axios.post(`${API}/promotions`, {
        code: promoCode,
        discount_type: 'PERCENTAGE',
        discount_value: 15,
        usage_limit: 50,
        start_time: new Date().toISOString(),
        end_time: new Date(Date.now() + 10 * 86400000).toISOString(),
        event_ids: eventId ? [eventId] : [],
      }, {
        headers: { Authorization: `Bearer ${tokens.org}` },
      });
      promoId = pRes.data.data?.id;
      assert('Module 8', '8.1 Organizer Create Promo Code', Boolean(promoId), `Code: ${promoCode}`);
    } catch (e) {
      assert('Module 8', '8.1 Organizer Create Promo Code', false, e.response?.data?.message || e.message);
    }

    if (eventId) {
      try {
        const invRes = await axios.post(`${API}/operations/organizer/staff-invitations`, {
          event_id: eventId,
          email: emails.staff,
          staff_role: 'CHECKIN_STAFF',
          session_ids: [sessionId],
        }, {
          headers: { Authorization: `Bearer ${tokens.org}` },
        });
        invitationId = invRes.data.data?.id;
        assert('Module 8', '8.2 Invite Staff Member to Event', Boolean(invitationId));
      } catch (e) {
        assert('Module 8', '8.2 Invite Staff Member to Event', false, e.response?.data?.message || e.message);
      }

      if (invitationId) {
        try {
          const acc = await axios.post(`${API}/operations/staff-invitations/${invitationId}/accept`, {}, {
            headers: { Authorization: `Bearer ${tokens.staff}` },
          });
          if (acc.data.data?.accessToken) {
            tokens.staff = acc.data.data.accessToken;
          }
          assert('Module 8', '8.3 Staff Accept Event Invitation', acc.data.success);
        } catch (e) {
          assert('Module 8', '8.3 Staff Accept Event Invitation', false, e.response?.data?.message || e.message);
        }
      }
    }

    // -----------------------------------------------------------------------
    // MODULE 3: BOOKING FLOW, HOLDS & CHECKOUT
    // -----------------------------------------------------------------------
    console.log('\n--- MODULE 3: BOOKING FLOW & CHECKOUT ---');

    if (eventId && freeTicketTypeId) {
      // 3.1 Ticket Hold Session
      try {
        const hold = await axios.post(`${API}/events/availability/hold`, {
          event_id: eventId,
          items: [{ ticket_type_id: freeTicketTypeId, quantity: 1 }],
        }, {
          headers: { Authorization: `Bearer ${tokens.cust}` },
        });
        assert('Module 3', '3.1 Acquire Ticket Hold Session', hold.data.success);
      } catch (e) {
        assert('Module 3', '3.1 Acquire Ticket Hold Session', false, e.response?.data?.message || e.message, e.response?.data);
      }

      // 3.2 Promo Code Validation
      try {
        const val = await axios.post(`${API}/promotions/public/events/${eventId}/validate`, {
          code: promoCode,
          order_amount: 150000,
        });
        assert('Module 3', '3.2 Public Promo Code Validation', val.data.data?.discount_amount > 0 || val.data.success);
      } catch (e) {
        assert('Module 3', '3.2 Public Promo Code Validation', false, e.response?.data?.message || e.message);
      }

      // 3.3 Complete Free Ticket Booking (0 VND)
      try {
        const chk = await axios.post(`${API}/orders/checkout`, {
          event_id: eventId,
          buyer_name: `Sys Customer ${runTag}`,
          buyer_email: emails.cust,
          buyer_phone: '0901234567',
          event_terms_accepted: true,
          items: [{ ticket_type_id: freeTicketTypeId, quantity: 1 }],
          attendees: [{ ticket_type_id: freeTicketTypeId, name: `Attendee ${runTag}`, email: emails.cust }],
        }, {
          headers: { Authorization: `Bearer ${tokens.cust}` },
        });
        orderId = chk.data.data?.order?.id || chk.data.data?.order_id;
        assert('Module 3', '3.3 Checkout Order (0 VND Free Flow)', Boolean(orderId));
      } catch (e) {
        assert('Module 3', '3.3 Checkout Order (0 VND Free Flow)', false, e.response?.data?.message || e.message, e.response?.data);
      }

      // 3.4 Customer Fetch Tickets
      try {
        const tix = await axios.get(`${API}/tickets/me`, {
          headers: { Authorization: `Bearer ${tokens.cust}` },
        });
        const ticketList = Array.isArray(tix.data.data) ? tix.data.data : (tix.data.data?.items || []);
        const found = ticketList.find(t => t.event?.id === eventId || t.event_id === eventId) || ticketList[0];
        ticketId = found?.id;
        ticketCode = found?.qr_code || found?.ticket_code;
        assert('Module 3', '3.4 Fetch Customer Tickets (/api/tickets/me)', Boolean(ticketId), `Code: ${ticketCode}`);
      } catch (e) {
        assert('Module 3', '3.4 Fetch Customer Tickets (/api/tickets/me)', false, e.response?.data?.message || e.message, e.response?.data);
      }
    }

    // -----------------------------------------------------------------------
    // MODULE 9: STAFF CHECK-IN (QR, MANUAL, ANTI-PASSBACK)
    // -----------------------------------------------------------------------
    console.log('\n--- MODULE 9: STAFF CHECK-IN & OPERATIONS ---');

    if (ticketId && ticketCode) {
      // Open session check-in window and event time in DB
      await db.query(`
        UPDATE event_sessions
        SET checkin_start_time = now() - interval '2 hours',
            start_time = now() - interval '1 hour',
            end_time = now() + interval '4 hours'
        WHERE id = $1
      `, [sessionId]);
      await db.query(`
        UPDATE events
        SET start_time = now() - interval '1 hour',
            end_time = now() + interval '4 hours'
        WHERE id = $1
      `, [eventId]);

      // 9.1 Staff Check-in by QR
      try {
        const cin = await axios.post(`${API}/staff/tickets/check-in/qr`, {
          qr_code: ticketCode,
        }, {
          headers: { Authorization: `Bearer ${tokens.staff}` },
        });
        assert('Module 9', '9.1 Staff Check-in via QR / Ticket Code', cin.data.success);
      } catch (e) {
        assert('Module 9', '9.1 Staff Check-in via QR / Ticket Code', false, e.response?.data?.message || e.message);
      }

      // 9.2 Anti-Passback Test (Duplicate check-in should be rejected)
      try {
        await axios.post(`${API}/staff/tickets/check-in/qr`, {
          qr_code: ticketCode,
        }, {
          headers: { Authorization: `Bearer ${tokens.staff}` },
        });
        assert('Module 9', '9.2 Anti-Passback (Reject Already Scanned Ticket)', false, 'Should have rejected duplicate scan');
      } catch (e) {
        assert('Module 9', '9.2 Anti-Passback (Reject Already Scanned Ticket)', e.response?.status === 400 || e.response?.status === 409);
      }
    }

    // -----------------------------------------------------------------------
    // MODULE 4: FEEDBACK, COMPLAINTS & REFUNDS
    // -----------------------------------------------------------------------
    console.log('\n--- MODULE 4: FEEDBACK, COMPLAINTS & TICKETS ---');

    if (eventId) {
      // 4.1 Submit Feedback
      try {
        const fb = await axios.post(`${API}/feedbacks`, {
          event_id: eventId,
          rating: 5,
          content: 'Fantastic concert sound and lighting!',
        }, {
          headers: { Authorization: `Bearer ${tokens.cust}` },
        });
        assert('Module 4', '4.1 Customer Submit Event Feedback', fb.data.success);
      } catch (e) {
        assert('Module 4', '4.1 Customer Submit Event Feedback', false, e.response?.data?.message || e.message, e.response?.data);
      }

      // 4.2 Submit Complaint
      try {
        const comp = await axios.post(`${API}/complaints`, {
          eventId: eventId,
          category: 'EVENT_QUALITY',
          title: 'Section A ventilation was slightly warm',
          description: 'Please turn on AC earlier.',
        }, {
          headers: { Authorization: `Bearer ${tokens.cust}` },
        });
        assert('Module 4', '4.2 Customer Submit Complaint', comp.data.success);
      } catch (e) {
        assert('Module 4', '4.2 Customer Submit Complaint', false, e.response?.data?.message || e.message, e.response?.data);
      }

      // 4.3 Get My Complaints
      try {
        const myComp = await axios.get(`${API}/complaints/my`, {
          headers: { Authorization: `Bearer ${tokens.cust}` },
        });
        assert('Module 4', '4.3 Customer View My Complaints', myComp.data.data?.items?.length > 0 || myComp.data.success);
      } catch (e) {
        assert('Module 4', '4.3 Customer View My Complaints', false, e.response?.data?.message || e.message, e.response?.data);
      }
    }

    // -----------------------------------------------------------------------
    // MODULE 10: ADMIN CONTROLS, DISPUTES & NOTIFICATIONS
    // -----------------------------------------------------------------------
    console.log('\n--- MODULE 10: ADMIN CONTROLS, DISPUTES & NOTIFICATIONS ---');

    try {
      const an = await axios.get(`${API}/admin/analytics/overview`, {
        headers: { Authorization: `Bearer ${tokens.admin}` },
      });
      assert('Module 10', '10.1 Admin System Overview Analytics', an.data.success);
    } catch (e) {
      assert('Module 10', '10.1 Admin System Overview Analytics', false, e.message);
    }

    try {
      const lock = await axios.post(`${API}/admin/users/${userIds.applicant}/lock`, {
        reason: 'Automated test lock verification',
        duration: 'PERMANENT',
      }, {
        headers: { Authorization: `Bearer ${tokens.admin}` },
      });
      const unlock = await axios.post(`${API}/admin/users/${userIds.applicant}/unlock`, {}, {
        headers: { Authorization: `Bearer ${tokens.admin}` },
      });
      assert('Module 10', '10.2 Admin User Lock & Unlock Control', lock.data.success && unlock.data.success);
    } catch (e) {
      assert('Module 10', '10.2 Admin User Lock & Unlock Control', false, e.response?.data?.message || e.message);
    }

    try {
      const plans = await axios.get(`${API}/admin/subscriptions`, {
        headers: { Authorization: `Bearer ${tokens.admin}` },
      });
      assert('Module 10', '10.3 Admin Subscription Plans Management', plans.data.data?.length > 0);
    } catch (e) {
      assert('Module 10', '10.3 Admin Subscription Plans Management', false, e.message);
    }

    try {
      const notifs = await axios.get(`${API}/notifications?limit=5`, {
        headers: { Authorization: `Bearer ${tokens.org}` },
      });
      assert('Module 10', '10.4 Realtime Notification System Query', notifs.data.success);
    } catch (e) {
      assert('Module 10', '10.4 Realtime Notification System Query', false, e.message);
    }

  } catch (err) {
    console.error('Fatal Suite Error:', err);
  } finally {
    // -----------------------------------------------------------------------
    // TEARDOWN & COMPLETE CLEANUP
    // -----------------------------------------------------------------------
    console.log('\n--- TEARDOWN: CLEANING UP ALL TEST DATA ---');
    const uids = Object.values(userIds).filter(Boolean);
    if (uids.length > 0) {
      const { rows: oRows } = await db.query("SELECT id FROM organizers WHERE user_id = ANY($1::uuid[])", [uids]);
      const oids = oRows.map(o => o.id);

      const { rows: eRows } = await db.query(
        "SELECT id FROM events WHERE organizer_id = ANY($1::uuid[]) OR title LIKE 'Sys Live%'",
        [oids.length ? oids : ['00000000-0000-0000-0000-000000000000']]
      );
      const eids = eRows.map(e => e.id);

      if (eids.length) {
        await db.query("DELETE FROM notifications WHERE event_id = ANY($1::uuid[])", [eids]).catch(() => {});
        await db.query("DELETE FROM customer_feedbacks WHERE event_id = ANY($1::uuid[])", [eids]).catch(() => {});
        await db.query("DELETE FROM staff_invitations WHERE event_id = ANY($1::uuid[])", [eids]).catch(() => {});
        await db.query("DELETE FROM event_staffs WHERE event_id = ANY($1::uuid[])", [eids]).catch(() => {});
        await db.query("DELETE FROM event_staff WHERE event_id = ANY($1::uuid[])", [eids]).catch(() => {});
        await db.query("DELETE FROM ticket_holds WHERE event_id = ANY($1::uuid[])", [eids]).catch(() => {});
        await db.query("DELETE FROM ticket_hold_sessions WHERE event_id = ANY($1::uuid[])", [eids]).catch(() => {});
        await db.query("DELETE FROM tickets WHERE event_id = ANY($1::uuid[])", [eids]).catch(() => {});
        await db.query("DELETE FROM order_items WHERE ticket_type_id IN (SELECT id FROM ticket_types WHERE event_session_id IN (SELECT id FROM event_sessions WHERE event_id = ANY($1::uuid[])))", [eids]).catch(() => {});
        await db.query("DELETE FROM orders WHERE id IN (SELECT order_id FROM order_items)").catch(() => {});
        await db.query("DELETE FROM ticket_types WHERE event_session_id IN (SELECT id FROM event_sessions WHERE event_id = ANY($1::uuid[]))", [eids]).catch(() => {});
        await db.query("DELETE FROM event_sessions WHERE event_id = ANY($1::uuid[])", [eids]).catch(() => {});
        await db.query("DELETE FROM promo_codes WHERE organizer_id = ANY($1::uuid[])", [oids.length ? oids : ['00000000-0000-0000-0000-000000000000']]).catch(() => {});
        await db.query("DELETE FROM events WHERE id = ANY($1::uuid[])", [eids]).catch(() => {});
      }

      await db.query("DELETE FROM customer_complaints WHERE user_id = ANY($1::uuid[])", [uids]).catch(() => {});
      await db.query("DELETE FROM notifications WHERE user_id = ANY($1::uuid[])", [uids]).catch(() => {});
      await db.query("DELETE FROM orders WHERE user_id = ANY($1::uuid[])", [uids]).catch(() => {});
      await db.query("DELETE FROM tickets WHERE attendee_email LIKE 'sys_%'").catch(() => {});
      await db.query("DELETE FROM seat_maps WHERE venue_id IN (SELECT id FROM venues WHERE organizer_id = ANY($1::uuid[]))", [oids.length ? oids : ['00000000-0000-0000-0000-000000000000']]).catch(() => {});
      await db.query("DELETE FROM venues WHERE organizer_id = ANY($1::uuid[])", [oids.length ? oids : ['00000000-0000-0000-0000-000000000000']]).catch(() => {});
      await db.query("DELETE FROM organizer_payment_channels WHERE organizer_id = ANY($1::uuid[])", [oids.length ? oids : ['00000000-0000-0000-0000-000000000000']]).catch(() => {});
      await db.query("DELETE FROM organizer_subscriptions WHERE organizer_id = ANY($1::uuid[])", [oids.length ? oids : ['00000000-0000-0000-0000-000000000000']]).catch(() => {});
      await db.query("DELETE FROM organizer_requests WHERE user_id = ANY($1::uuid[])", [uids]).catch(() => {});
      await db.query("DELETE FROM organizers WHERE user_id = ANY($1::uuid[])", [uids]).catch(() => {});
      await db.query("DELETE FROM user_roles WHERE user_id = ANY($1::uuid[])", [uids]).catch(() => {});
      await db.query("DELETE FROM users WHERE id = ANY($1::uuid[])", [uids]).catch(() => {});
      console.log('Teardown complete. All test artifacts purged.');
    }

    await db.pool?.end?.();

    console.log('\n======================================================================');
    console.log(`   FULL SYSTEM AUTOMATION SUITE: ${passCount} PASSED / ${failCount} FAILED   `);
    console.log('======================================================================\n');

    process.exit(failCount === 0 ? 0 : 1);
  }
}

run();
