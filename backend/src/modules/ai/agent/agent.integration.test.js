const fs = require('fs');
const ollamaClient = require('../../../infrastructure/ai/ollama.client');
const userService = require('../../user/user.service');
const eventsService = require('../../events/events.service');
const eventsRepository = require('../../events/events.repository');
const ragService = require('../rag/rag.service');
const aiAssistant = require('../aiAssistant.service');

jest.mock('../../../infrastructure/database/db.client', () => ({
  query: jest.fn().mockResolvedValue({ rows: [] }),
}));

jest.setTimeout(15000);

describe('Agent Orchestration & Security Integration', () => {
  beforeEach(() => {
    jest.spyOn(userService, 'getProfile').mockResolvedValue(null);
    jest.spyOn(eventsService, 'getPublicEvents').mockResolvedValue({ items: [] });
    jest.spyOn(eventsRepository, 'findPublicEvents').mockResolvedValue({ rows: [], total: 0 });
    jest.spyOn(ragService, 'retrieve').mockResolvedValue([]);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  test('blocks unauthorized user-scoped tools when userId is null', async () => {
    const ordersRes = await aiAssistant.executeTool(null, 'getUserOrders', { limit: 5 }, {});
    expect(ordersRes.error).toMatch(/đăng nhập/i);

    const ticketsRes = await aiAssistant.executeTool(null, 'getUserTickets', { status: 'VALID' }, {});
    expect(ticketsRes.error).toMatch(/đăng nhập/i);

    const refundsRes = await aiAssistant.executeTool(null, 'getRefundStatus', {}, {});
    expect(refundsRes.error).toMatch(/đăng nhập/i);
  });

  test('detects and breaks duplicate tool-call loops in AgentLoop', async () => {
    const chatSpy = jest.spyOn(ollamaClient, 'chat').mockResolvedValue({
      content: '',
      model: 'qwen3:8b',
      tool_calls: [
        {
          id: 'call_loop_1',
          function: { name: 'getRefundPolicy', arguments: {} },
        },
      ],
    });

    const reply = await aiAssistant.chat('user-123', 'Tư vấn sự kiện cuối tuần giúp tôi', []);
    // Loop 1 executes getRefundPolicy; Loop 2 sees duplicate signature and breaks immediately
    expect(chatSpy).toHaveBeenCalledTimes(2);
    expect(reply.role).toBe('assistant');
    expect(typeof reply.content).toBe('string');
    expect(reply.content.length).toBeGreaterThan(10);
  });

  test('recovers gracefully when Ollama throws timeout/network error', async () => {
    jest.spyOn(ollamaClient, 'chat').mockRejectedValue(new Error('Ollama request timed out after 60000ms'));
    const reply = await aiAssistant.chat('user-123', 'Tư vấn sự kiện cuối tuần', []);
    expect(reply.role).toBe('assistant');
    expect(reply.content).toBeTruthy();
  });

  test('_logConversationSample masks PII and strips dynamic system prompt', async () => {
    const appendSpy = jest.spyOn(fs.promises, 'appendFile').mockResolvedValue(undefined);
    jest.spyOn(fs.promises, 'mkdir').mockResolvedValue(undefined);

    await aiAssistant._logConversationSample(
      [
        { role: 'system', content: 'SECRET_SYSTEM_PROMPT_WITH_USER_EMAIL_secret@example.com' },
        { role: 'user', content: 'Email của tôi là nguyen.van.a@gmail.com và SĐT 0912345678' },
      ],
      'Eve đã ghi nhận SĐT 0912345678 và email nguyen.van.a@gmail.com'
    );

    expect(appendSpy).toHaveBeenCalledTimes(1);
    const writtenLine = appendSpy.mock.calls[0][1];
    expect(writtenLine).not.toContain('secret@example.com');
    expect(writtenLine).not.toContain('nguyen.van.a@gmail.com');
    expect(writtenLine).not.toContain('0912345678');
    expect(writtenLine).toContain('09****5678');
  });
});
