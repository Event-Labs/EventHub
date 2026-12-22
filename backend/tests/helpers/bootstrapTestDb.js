'use strict';
const fs = require('fs');
const path = require('path');
const { Client } = require('pg');

const TEST_DB_URL = 'postgresql://postgres@127.0.0.1:5433/eventhub_test';

const ENUMS_SQL = `
CREATE EXTENSION IF NOT EXISTS pgcrypto;
CREATE EXTENSION IF NOT EXISTS "uuid-ossp";

DO $$ BEGIN CREATE TYPE user_status_enum AS ENUM ('ACTIVE', 'INACTIVE', 'LOCKED', 'SUSPENDED'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE TYPE role_enum AS ENUM ('CUSTOMER', 'ORGANIZER', 'STAFF', 'ADMIN', 'SUPER_ADMIN'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE TYPE organizer_status_enum AS ENUM ('ACTIVE', 'INACTIVE', 'SUSPENDED'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE TYPE organizer_request_status_enum AS ENUM ('PENDING', 'APPROVED', 'REJECTED'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE TYPE payment_provider_enum AS ENUM ('PAYOS', 'VNPAY', 'MOMO', 'MANUAL'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE TYPE event_status_enum AS ENUM ('DRAFT', 'PENDING_REVIEW', 'APPROVED', 'REJECTED', 'PUBLISHED', 'COMPLETED', 'CANCELLED', 'HIDDEN'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE TYPE approval_status_enum AS ENUM ('PENDING', 'APPROVED', 'REJECTED'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE TYPE session_status_enum AS ENUM ('UPCOMING', 'ONGOING', 'COMPLETED', 'CANCELLED', 'POSTPONED'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE TYPE seat_status_enum AS ENUM ('AVAILABLE', 'HELD', 'SOLD', 'BLOCKED', 'BOOKED', 'LOCKED'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE TYPE order_status_enum AS ENUM ('PENDING', 'PAID', 'CONFIRMED', 'CANCELLED', 'EXPIRED', 'REFUND_REQUESTED', 'REFUNDED', 'FAILED'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE TYPE ticket_status_enum AS ENUM ('VALID', 'USED', 'CANCELLED', 'EXPIRED', 'REFUND_PENDING', 'REFUND_REQUESTED', 'REFUNDED'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE TYPE hold_status_enum AS ENUM ('ACTIVE', 'CONFIRMED', 'RELEASED', 'EXPIRED'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE TYPE ticket_hold_status_enum AS ENUM ('ACTIVE', 'CONFIRMED', 'RELEASED', 'EXPIRED'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE TYPE payment_status_enum AS ENUM ('PENDING', 'PAID', 'FAILED', 'CANCELLED', 'EXPIRED', 'REFUNDED'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE TYPE promo_discount_type_enum AS ENUM ('PERCENTAGE', 'FIXED_AMOUNT'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE TYPE subscription_status_enum AS ENUM ('ACTIVE', 'EXPIRED', 'CANCELLED', 'PENDING'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE TYPE notification_type_enum AS ENUM ('SYSTEM', 'EVENT', 'PAYMENT', 'REFUND', 'SECURITY_ALERT', 'CHECKIN', 'PROMOTION'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
`;

const KNOWN_ENUMS = new Set([
  'user_status_enum',
  'role_enum',
  'organizer_status_enum',
  'organizer_request_status_enum',
  'payment_provider_enum',
  'event_status_enum',
  'approval_status_enum',
  'session_status_enum',
  'seat_status_enum',
  'order_status_enum',
  'ticket_status_enum',
  'hold_status_enum',
  'ticket_hold_status_enum',
  'payment_status_enum',
  'promo_discount_type_enum',
  'subscription_status_enum',
  'notification_type_enum',
]);

function mapColumnType(col) {
  const udt = String(col.udt_name || '').toLowerCase();
  const dt = String(col.data_type || '').toLowerCase();
  if (udt === 'uuid') return 'UUID';
  if (udt === 'bool') return 'BOOLEAN';
  if (udt === 'int4') return 'INTEGER';
  if (udt === 'int8') return 'BIGINT';
  if (udt === 'numeric') return 'NUMERIC';
  if (udt === 'float8') return 'DOUBLE PRECISION';
  if (udt === 'timestamptz') return 'TIMESTAMPTZ';
  if (udt === 'timestamp') return 'TIMESTAMP';
  if (udt === 'date') return 'DATE';
  if (udt === 'jsonb') return 'JSONB';
  if (udt === 'json') return 'JSON';
  if (udt === 'text') return 'TEXT';
  if (udt === 'varchar' || dt === 'character varying') return 'VARCHAR(500)';
  if (udt.endsWith('_enum')) return KNOWN_ENUMS.has(udt) ? udt : 'VARCHAR(80)';
  if (udt === 'vector') return 'TEXT';
  if (udt === '_text') return 'TEXT[]';
  if (udt === '_uuid') return 'UUID[]';
  return 'TEXT';
}

async function bootstrapTestDb(connectionString = TEST_DB_URL) {
  const schemaPath = path.resolve(__dirname, '..', '..', 'full_db_schema.json');
  const schema = JSON.parse(fs.readFileSync(schemaPath, 'utf8'));

  const client = new Client({ connectionString });
  await client.connect();

  try {
    await client.query(ENUMS_SQL);

    // Create all tables from full_db_schema.json without FKs first
    for (const [tableName, meta] of Object.entries(schema)) {
      const cols = meta.columns || [];
      if (cols.length === 0) continue;

      const colDefs = cols.map((col) => {
        const colType = mapColumnType(col);
        const parts = [`"${col.column_name}" ${colType}`];
        if (col.column_name === 'id' && colType === 'UUID') {
          parts.push('PRIMARY KEY DEFAULT gen_random_uuid()');
        } else {
          if (col.column_name === 'created_at' || col.column_name === 'updated_at') {
            parts.push('DEFAULT NOW()');
          }
          if (col.column_name === 'is_default') parts.push('DEFAULT TRUE');
          if (col.column_name === 'is_deleted' || col.column_name === 'is_disabled') parts.push('DEFAULT FALSE');
          if (col.column_name === 'email_verified' || col.column_name === 'two_factor_enabled') parts.push('DEFAULT FALSE');
          if (col.column_name === 'used_count' || col.column_name === 'refunded_amount' || col.column_name === 'platform_fee' || col.column_name === 'discount_amount') parts.push('DEFAULT 0');
          if (col.column_name === 'version') parts.push('DEFAULT 1');
          if (col.column_name === 'audit_trail' || col.column_name === 'sales_blocks' || col.column_name === 'metadata') parts.push("DEFAULT '{}'::jsonb");
          if (col.column_name === 'currency') parts.push("DEFAULT 'VND'");
        }
        return parts.join(' ');
      });

      await client.query(`CREATE TABLE IF NOT EXISTS "${tableName}" (${colDefs.join(', ')})`);
    }

    // Ensure unique indexes/constraints expected by ON CONFLICT and FKs
    await client.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS uq_opc_organizer_default
        ON organizer_payment_channels(organizer_id) WHERE is_default = TRUE;
      CREATE UNIQUE INDEX IF NOT EXISTS uq_payment_orders_provider_code
        ON payment_orders(provider_order_code) WHERE provider_order_code IS NOT NULL;
      CREATE UNIQUE INDEX IF NOT EXISTS uq_orders_order_code
        ON orders(order_code) WHERE order_code IS NOT NULL;
      CREATE UNIQUE INDEX IF NOT EXISTS uq_tickets_ticket_code
        ON tickets(ticket_code) WHERE ticket_code IS NOT NULL;
      CREATE UNIQUE INDEX IF NOT EXISTS uq_users_email
        ON users(email) WHERE email IS NOT NULL;
      CREATE UNIQUE INDEX IF NOT EXISTS uq_promo_codes_code
        ON promo_codes(code);
    `);

    // Ensure session_seats has updated_at & subscription_payment_orders / ticket_hold_sessions tables exist
    await client.query(`
      ALTER TABLE session_seats ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ DEFAULT NOW();
      CREATE TABLE IF NOT EXISTS ticket_hold_sessions (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        user_id UUID NOT NULL,
        event_id UUID NOT NULL,
        order_id UUID,
        status VARCHAR(30) NOT NULL DEFAULT 'ACTIVE',
        expires_at TIMESTAMPTZ,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      );
      CREATE TABLE IF NOT EXISTS security_activity_logs (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        user_id UUID REFERENCES users(id) ON DELETE SET NULL,
        event_id UUID REFERENCES events(id) ON DELETE SET NULL,
        action VARCHAR(100) NOT NULL,
        risk_score INTEGER DEFAULT 0,
        ip_address VARCHAR(100),
        user_agent TEXT,
        device_id VARCHAR(255),
        details JSONB DEFAULT '{}'::jsonb,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE TABLE IF NOT EXISTS subscription_payment_orders (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        organizer_id UUID NOT NULL,
        subscription_id UUID,
        provider VARCHAR(30) DEFAULT 'PAYOS',
        provider_order_code BIGINT UNIQUE,
        amount NUMERIC(15,2) NOT NULL DEFAULT 0,
        status VARCHAR(30) NOT NULL DEFAULT 'PENDING',
        checkout_url TEXT,
        qr_code TEXT,
        paid_at TIMESTAMPTZ,
        expired_at TIMESTAMPTZ,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      );
    `);

    // Apply key incremental SQL migrations idempotently
    const scriptsDir = path.resolve(__dirname, '..', '..', 'scripts');
    const orderedMigrations = [
      '20261015_create_organizer_egress_gateways.sql',
      '20261026_encrypt_payment_channel_fields.sql',
      '20261027_upgrade_existing_tables_business_rules.sql',
      '20261028_zero_amount_and_free_tickets.sql',
      '20261109_add_locale_to_users_and_orders.sql',
      '20261123_ticket_hold_security.sql',
      '20261202_encrypt_pii_and_refund_columns.sql',
      '20261204_event_rescheduling.sql',
      '20261221_payment_refund_security_hardening.sql',
    ];

    for (const file of orderedMigrations) {
      const sqlPath = path.join(scriptsDir, file);
      if (!fs.existsSync(sqlPath)) continue;
      const sql = fs.readFileSync(sqlPath, 'utf8');
      try {
        await client.query(sql);
      } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        // Ignore idempotent duplicate errors if table/column already exists from full_db_schema.json
        if (!/already exists|duplicate/i.test(err.message)) {
          console.warn(`[bootstrapTestDb] Warning in ${file}: ${err.message}`);
        }
      }
    }

    // Re-run our hardening migration cleanly inside a transaction to ensure 100% applied
    const hardeningSql = fs.readFileSync(
      path.join(scriptsDir, '20261221_payment_refund_security_hardening.sql'),
      'utf8'
    );
    await client.query(hardeningSql);
  } finally {
    await client.end();
  }
}

if (require.main === module) {
  bootstrapTestDb()
    .then(() => console.log('[bootstrapTestDb] eventhub_test bootstrapped successfully.'))
    .catch((err) => {
      console.error('[bootstrapTestDb] Failed:', err);
      process.exit(1);
    });
}

module.exports = { bootstrapTestDb, TEST_DB_URL };
