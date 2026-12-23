const logger = require('../../core/logger');
const eventsListAdminRepository = require('./events.list.repository');

class EventsListAdminService {
  async listEvents({ page, limit, status, view }) {
    try {
      return await eventsListAdminRepository.findEvents({ page, limit, status, view });
    } catch (err) {
      logger.error('[EventsListAdminService] listEvents failed:', err);
      throw err;
    }
  }
}

module.exports = new EventsListAdminService();
