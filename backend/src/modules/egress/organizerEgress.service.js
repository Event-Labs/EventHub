const db = require('../../infrastructure/database/db.client');
const organizerEgressRepository = require('./organizerEgress.repository');
const payoutEgress = require('../payments/payoutEgress');
const logger = require('../../core/logger');

class OrganizerEgressService {
  /**
   * Verify and return the shared static outbound public IP through the configured egress path.
   * Never returns a hardcoded fallback IP.
   */
  async getRealPublicIp({ forceRefresh = false } = {}) {
    const status = await payoutEgress.verifyEgressIp({ forceRefresh });
    if (status.ok && status.actualIp) {
      return status.actualIp;
    }
    return status.expectedIp || null;
  }

  /**
   * Resolve an identifier that may be either an organizers.id or an organizers.user_id
   * to the canonical organizers.id (matching foreign key constraint).
   */
  async resolveCanonicalOrganizerId(inputOrUserId, client = db) {
    if (!inputOrUserId) return null;

    const directCheck = await client.query(
      `SELECT id FROM organizers WHERE id = $1 LIMIT 1`,
      [inputOrUserId]
    );
    if (directCheck.rows.length > 0) {
      return directCheck.rows[0].id;
    }

    const userCheck = await client.query(
      `SELECT id FROM organizers WHERE user_id = $1 LIMIT 1`,
      [inputOrUserId]
    );
    if (userCheck.rows.length > 0) {
      return userCheck.rows[0].id;
    }

    return null;
  }

  async getEgressByOrganizerId(rawOrgId) {
    if (!rawOrgId) return null;
    const canonicalId = await this.resolveCanonicalOrganizerId(rawOrgId);
    if (!canonicalId) return null;
    return organizerEgressRepository.findByOrganizerId(canonicalId);
  }

  /**
   * Provision or sync the organizer's shared static egress gateway row safely.
   * Never modifies organizer_payment_channels credentials, and never crashes Payment Settings
   * when the external IP probe temporarily fails.
   */
  async ensureEgressGateway(rawOrgId, { forceRefresh = false } = {}) {
    if (!rawOrgId) {
      throw new Error('organizerId is required to ensure egress gateway');
    }

    const canonicalId = await this.resolveCanonicalOrganizerId(rawOrgId);
    if (!canonicalId) {
      throw new Error(`Organizer record not found for id/user_id: ${rawOrgId}`);
    }

    const probe = await payoutEgress.verifyEgressIp({ forceRefresh });
    const cfg = payoutEgress.getEgressConfig();
    const ipToStore = probe.expectedIp || probe.actualIp || 'UNCONFIGURED';
    const gatewayStatus = probe.ok ? 'ACTIVE' : 'ERROR';

    const existing = await organizerEgressRepository.findByOrganizerId(canonicalId);
    const whitelistStatus = existing?.payos_whitelist_status || 'UNKNOWN_UNTIL_PAYOS_CHECK';

    try {
      const record = await organizerEgressRepository.upsertByOrganizerId(canonicalId, {
        gateway_type: cfg.mode === 'DIRECT_NAT' ? 'DEDICATED_NAT' : cfg.mode === 'STATIC_PROXY' ? 'STATIC_PROXY' : 'UNCONFIGURED',
        egress_ip: ipToStore,
        proxy_url: null, // Never persist proxy credentials in organizer rows
        status: gatewayStatus,
        is_mock: false,
        last_verified_at: probe.ok ? new Date() : null,
        egress_mode: cfg.mode,
        expected_egress_ip: probe.expectedIp || null,
        last_verified_ip: probe.actualIp || null,
        payos_whitelist_status: whitelistStatus,
        last_error_code: probe.errorCode || null,
        metadata: {
          shared_static_egress: true,
          proxy_configured: probe.proxyConfigured,
          gateway_available: probe.gatewayAvailable,
          ip_verified: probe.ipVerified,
          last_probe_message: probe.message,
        },
      });
      return record;
    } catch (err) {
      logger.error(
        `[ORGANIZER_EGRESS] Failed to upsert egress gateway for organizerId=${canonicalId}: ${err.message}`
      );
      throw err;
    }
  }

  /**
   * Actively verifies gateway readiness via the real outbound network path.
   */
  async verifyGatewayReady(rawOrgId, { forceRefresh = false } = {}) {
    const gateway = await this.getEgressByOrganizerId(rawOrgId);
    const probe = await payoutEgress.verifyEgressIp({ forceRefresh });

    return {
      ready: Boolean(probe.ok),
      is_mock: false,
      mode: probe.mode,
      expected_egress_ip: probe.expectedIp || gateway?.expected_egress_ip || null,
      actual_outbound_ip: probe.actualIp || null,
      egress_ip: probe.expectedIp || gateway?.egress_ip || null,
      proxy_configured: probe.proxyConfigured,
      gateway_available: probe.gatewayAvailable,
      ip_verified: probe.ipVerified,
      verified_at: probe.verifiedAt,
      payos_whitelist_status: gateway?.payos_whitelist_status || 'UNKNOWN_UNTIL_PAYOS_CHECK',
      error_code: probe.errorCode || null,
      message: probe.message,
    };
  }

  /**
   * Instant non-blocking snapshot for initial Payment Settings page load (< 20ms).
   * Reads existing DB row + in-memory IP probe cache; schedules background probe if stale/missing.
   */
  async getFastEgressSnapshot(canonicalOrgId) {
    const gateway = await organizerEgressRepository.findByOrganizerId(canonicalOrgId);
    const cached = payoutEgress.getCachedEgressStatus();

    if ((cached.checking || !gateway) && cached.mode !== 'UNCONFIGURED') {
      setImmediate(() => {
        this.ensureEgressGateway(canonicalOrgId).catch(() => {});
      });
    }

    const egressStatus = {
      ready: Boolean(cached.ok),
      checking: Boolean(cached.checking),
      is_mock: false,
      mode: cached.mode,
      expected_egress_ip: cached.expectedIp || gateway?.expected_egress_ip || null,
      actual_outbound_ip: cached.actualIp || gateway?.last_verified_ip || null,
      egress_ip: cached.expectedIp || gateway?.egress_ip || null,
      proxy_configured: cached.proxyConfigured,
      gateway_available: cached.gatewayAvailable,
      ip_verified: cached.ipVerified,
      verified_at: cached.verifiedAt || gateway?.last_verified_at || null,
      payos_whitelist_status: gateway?.payos_whitelist_status || 'UNKNOWN_UNTIL_PAYOS_CHECK',
      error_code: cached.errorCode || null,
      message: cached.message,
    };

    return { egress: gateway, egressStatus };
  }

  async getOutboundDispatcher() {
    return payoutEgress.getOutboundDispatcher();
  }

  async markPayosWhitelistStatus(rawOrgId, whitelistStatus, errorCode = null) {
    const canonicalId = await this.resolveCanonicalOrganizerId(rawOrgId);
    if (!canonicalId) return null;
    return organizerEgressRepository.updatePayosWhitelistStatus(canonicalId, whitelistStatus, errorCode);
  }

  async updateStatus(rawOrgId, status) {
    const canonicalId = await this.resolveCanonicalOrganizerId(rawOrgId);
    if (!canonicalId) return null;
    return organizerEgressRepository.updateStatus(canonicalId, status, new Date());
  }
}

module.exports = new OrganizerEgressService();
