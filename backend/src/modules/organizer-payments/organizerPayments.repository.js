const pool = require('../../infrastructure/database/db.client');

class OrganizerPaymentsRepository {
  async findChannelById(channelId, client = pool) {
    const { rows } = await client.query(
      `SELECT * FROM organizer_payment_channels WHERE id = $1 LIMIT 1`,
      [channelId]
    );
    return rows[0] || null;
  }

  async findChannelByOrganizerId(organizerId, client = pool) {
    const { rows } = await client.query(
      `SELECT * FROM organizer_payment_channels 
       WHERE organizer_id = $1 
          OR organizer_id IN (SELECT id FROM organizers WHERE user_id = $1)
       ORDER BY is_default DESC NULLS LAST, updated_at DESC LIMIT 1`,
      [organizerId]
    );
    return rows[0] || null;
  }

  async _updatePrimaryChannel(organizerId, setClause, params = [], client = pool) {
    const orgParamIndex = params.length + 1;
    const { rows } = await client.query(
      `UPDATE organizer_payment_channels
       SET ${setClause}, updated_at = NOW()
       WHERE id = (
         SELECT id FROM organizer_payment_channels
         WHERE organizer_id = $${orgParamIndex}
         ORDER BY is_default DESC NULLS LAST, updated_at DESC
         LIMIT 1
       )
       RETURNING *`,
      [...params, organizerId]
    );
    return rows[0] || null;
  }

  async upsertChannel(organizerId, data, client = pool) {
    const {
      provider,
      client_id,
      api_key_encrypted,
      checksum_key_encrypted,
      bank_name,
      bank_account_number,
      bank_account_holder,
      status,
      is_default,
      config_version = 1,
      bank_verification_level = 'DECLARED',
      bank_kyc_match_status = 'UNAVAILABLE',
      bank_kyc_match_note = null,
    } = data;

    const { rows } = await client.query(
      `INSERT INTO organizer_payment_channels 
        (
          organizer_id,
          provider,
          client_id,
          api_key_encrypted,
          checksum_key_encrypted,
          bank_name,
          bank_account_number,
          bank_account_holder,
          status,
          is_default,
          config_version,
          bank_verification_level,
          bank_kyc_match_status,
          bank_kyc_match_note,
          disabled_at
        )
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, NULL)
       ON CONFLICT (organizer_id) WHERE is_default = TRUE DO UPDATE SET
        provider = EXCLUDED.provider,
        client_id = EXCLUDED.client_id,
        api_key_encrypted = COALESCE(EXCLUDED.api_key_encrypted, organizer_payment_channels.api_key_encrypted),
        checksum_key_encrypted = COALESCE(EXCLUDED.checksum_key_encrypted, organizer_payment_channels.checksum_key_encrypted),
        bank_name = EXCLUDED.bank_name,
        bank_account_number = EXCLUDED.bank_account_number,
        bank_account_holder = EXCLUDED.bank_account_holder,
        status = EXCLUDED.status,
        config_version = EXCLUDED.config_version,
        bank_verification_level = EXCLUDED.bank_verification_level,
        bank_kyc_match_status = EXCLUDED.bank_kyc_match_status,
        bank_kyc_match_note = EXCLUDED.bank_kyc_match_note,
        disabled_at = NULL,
        updated_at = NOW()
       RETURNING *`,
      [
        organizerId,
        provider || 'PAYOS',
        client_id,
        api_key_encrypted,
        checksum_key_encrypted,
        bank_name,
        bank_account_number,
        bank_account_holder,
        status || 'PENDING',
        is_default !== false,
        config_version,
        bank_verification_level,
        bank_kyc_match_status,
        bank_kyc_match_note,
      ]
    );
    return rows[0];
  }

  async updateChannelStatus(organizerId, status, client = pool) {
    return this._updatePrimaryChannel(organizerId, 'status = $1', [status], client);
  }

  async updatePayoutChannel(organizerId, data, client = pool) {
    const {
      payout_client_id,
      payout_api_key_encrypted,
      payout_checksum_key_encrypted,
      payout_status,
      payout_config_version,
      payout_verification_level,
    } = data;
    return this._updatePrimaryChannel(
      organizerId,
      `payout_client_id = $1,
       payout_api_key_encrypted = COALESCE($2, payout_api_key_encrypted),
       payout_checksum_key_encrypted = COALESCE($3, payout_checksum_key_encrypted),
       payout_status = $4,
       payout_config_version = COALESCE($5, payout_config_version),
       payout_verification_level = COALESCE($6, payout_verification_level)`,
      [
        payout_client_id,
        payout_api_key_encrypted,
        payout_checksum_key_encrypted,
        payout_status || 'PENDING',
        payout_config_version ?? null,
        payout_verification_level ?? null,
      ],
      client
    );
  }

  async updatePayoutStatus(organizerId, status, verificationLevel = null, client = pool) {
    if (verificationLevel) {
      return this._updatePrimaryChannel(
        organizerId,
        'payout_status = $1, payout_verification_level = $2',
        [status, verificationLevel],
        client
      );
    }
    return this._updatePrimaryChannel(organizerId, 'payout_status = $1', [status], client);
  }

  async clearPayoutCredentials(organizerId, payoutConfigVersion = null, verificationLevel = 'CREDENTIALS_AUTH_VERIFIED', client = pool) {
    return this._updatePrimaryChannel(
      organizerId,
      `payout_client_id = NULL,
       payout_api_key_encrypted = NULL,
       payout_checksum_key_encrypted = NULL,
       payout_status = 'SAME_AS_INBOUND',
       payout_config_version = COALESCE($1, payout_config_version),
       payout_verification_level = $2`,
      [payoutConfigVersion, verificationLevel],
      client
    );
  }

  async disableChannel(organizerId, client = pool) {
    return this._updatePrimaryChannel(
      organizerId,
      `status = 'DISABLED', payout_status = 'DISABLED', disabled_at = NOW()`,
      [],
      client
    );
  }

  async freezeChannel(organizerId, client = pool) {
    return this._updatePrimaryChannel(
      organizerId,
      `status = 'FROZEN',
       payout_status = CASE WHEN payout_status IN ('ACTIVE', 'SAME_AS_INBOUND') THEN 'FROZEN' ELSE payout_status END`,
      [],
      client
    );
  }

  async unfreezeChannel(organizerId, { restorePayoutStatus = 'UNCONFIGURED' } = {}, client = pool) {
    return this._updatePrimaryChannel(
      organizerId,
      `status = 'ACTIVE',
       payout_status = CASE WHEN payout_status = 'FROZEN' THEN $1 ELSE payout_status END,
       disabled_at = NULL`,
      [restorePayoutStatus],
      client
    );
  }

  async recordKeyVersion({
    paymentChannelId,
    organizerId,
    channelType,
    version,
    clientId,
    apiKeyEncrypted,
    checksumKeyEncrypted,
  }, client = pool) {
    const { rows } = await client.query(
      `SELECT id, organizer_id, key_version_history
       FROM organizer_payment_channels
       WHERE id = $1
       FOR UPDATE`,
      [paymentChannelId]
    );
    const channelRow = rows[0];
    if (!channelRow) return null;

    const nowIso = new Date().toISOString();
    const history = Array.isArray(channelRow.key_version_history) ? [...channelRow.key_version_history] : [];
    const verNum = Number(version);

    const updatedHistory = history.map((entry) => {
      if (
        entry &&
        entry.channel_type === channelType &&
        entry.status === 'ACTIVE' &&
        Number(entry.version) !== verNum
      ) {
        return { ...entry, status: 'SUPERSEDED', superseded_at: nowIso };
      }
      return entry;
    });

    const newEntry = {
      payment_channel_id: paymentChannelId,
      organizer_id: organizerId || channelRow.organizer_id,
      channel_type: channelType,
      version: verNum,
      client_id: clientId,
      api_key_encrypted: apiKeyEncrypted,
      checksum_key_encrypted: checksumKeyEncrypted,
      status: 'ACTIVE',
      created_at: nowIso,
      superseded_at: null,
    };

    const existingIdx = updatedHistory.findIndex(
      (entry) => entry && entry.channel_type === channelType && Number(entry.version) === verNum
    );
    if (existingIdx >= 0) {
      updatedHistory[existingIdx] = newEntry;
    } else {
      updatedHistory.push(newEntry);
    }

    await client.query(
      `UPDATE organizer_payment_channels
       SET key_version_history = $2::jsonb,
           updated_at = NOW()
       WHERE id = $1`,
      [paymentChannelId, JSON.stringify(updatedHistory)]
    );

    return newEntry;
  }

  async findKeyVersion(paymentChannelId, channelType, version, client = pool) {
    const { rows } = await client.query(
      `SELECT key_version_history FROM organizer_payment_channels WHERE id = $1 LIMIT 1`,
      [paymentChannelId]
    );
    const history = Array.isArray(rows[0]?.key_version_history) ? rows[0].key_version_history : [];
    const verNum = Number(version);
    return (
      history.find((entry) => entry && entry.channel_type === channelType && Number(entry.version) === verNum) ||
      null
    );
  }

  async findKeyVersionsByChannel(paymentChannelId, channelType, client = pool) {
    const { rows } = await client.query(
      `SELECT key_version_history FROM organizer_payment_channels WHERE id = $1 LIMIT 1`,
      [paymentChannelId]
    );
    const history = Array.isArray(rows[0]?.key_version_history) ? rows[0].key_version_history : [];
    return history
      .filter((entry) => entry && entry.channel_type === channelType)
      .sort((a, b) => Number(b.version || 0) - Number(a.version || 0));
  }
}

module.exports = new OrganizerPaymentsRepository();
