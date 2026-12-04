jest.mock('./promotions.repository', () => ({
  findEventsByIds: jest.fn(),
  countEligibleEventsByOrganizer: jest.fn(),
  findAvailableForPublicEvent: jest.fn(),
  findByCodeForPublicEvent: jest.fn(),
  hasUserUsedPromo: jest.fn(),
  findById: jest.fn(),
  create: jest.fn(),
  update: jest.fn(),
}));

jest.mock('../events/events.repository', () => ({
  findOrganizerByUserId: jest.fn(),
}));

jest.mock('../organizer-subscriptions/subscriptionGuard.service', () => ({
  assertPromoCreationAllowed: jest.fn(),
  assertActivePlan: jest.fn(),
}));

const promotionsService = require('./promotions.service');
const promotionsRepository = require('./promotions.repository');
const eventsRepository = require('../events/events.repository');
const subscriptionGuard = require('../organizer-subscriptions/subscriptionGuard.service');

describe('promotions.service event eligibility', () => {
  const userId = 'user-1';
  const organizerId = 'org-1';
  const futureStart = new Date(Date.now() + 86400000).toISOString();
  const futureEnd = new Date(Date.now() + 2 * 86400000).toISOString();
  const pastStart = new Date(Date.now() - 3 * 86400000).toISOString();
  const pastEnd = new Date(Date.now() - 86400000).toISOString();

  const eligibleEvent = {
    id: '11111111-1111-1111-1111-111111111111',
    title: 'Eligible Public Event',
    organizer_id: organizerId,
    status: 'PUBLISHED',
    approval_status: 'APPROVED',
    visibility: 'PUBLIC',
    display_state: 'VISIBLE',
    sales_status: 'ON_SALE',
    start_time: futureStart,
    end_time: futureEnd,
  };

  beforeEach(() => {
    jest.clearAllMocks();
    eventsRepository.findOrganizerByUserId.mockResolvedValue({ id: organizerId });
    subscriptionGuard.assertPromoCreationAllowed.mockResolvedValue({});
    promotionsRepository.create.mockImplementation(async (data) => ({ id: 'promo-1', ...data }));
  });

  const basePayload = {
    code: 'SUMMER50',
    discount_type: 'PERCENTAGE',
    discount_value: 20,
    start_time: futureStart,
    end_time: futureEnd,
  };

  it('allows creating promo for approved, published, public, non-ended event', async () => {
    promotionsRepository.findEventsByIds.mockResolvedValue([eligibleEvent]);

    const result = await promotionsService.createPromo(
      { ...basePayload, eventIds: [eligibleEvent.id] },
      userId,
    );

    expect(result.eventIds).toEqual([eligibleEvent.id]);
    expect(promotionsRepository.create).toHaveBeenCalledTimes(1);
  });

  it('allows applyToAllEvents when organizer has at least one eligible event', async () => {
    promotionsRepository.countEligibleEventsByOrganizer.mockResolvedValue(2);

    const result = await promotionsService.createPromo(
      { ...basePayload, applyToAllEvents: true },
      userId,
    );

    expect(result.eventIds).toEqual([]);
    expect(promotionsRepository.countEligibleEventsByOrganizer).toHaveBeenCalledWith(organizerId);
    expect(promotionsRepository.create).toHaveBeenCalledTimes(1);
  });

  it('rejects applyToAllEvents when organizer has zero eligible events', async () => {
    promotionsRepository.countEligibleEventsByOrganizer.mockResolvedValue(0);

    await expect(
      promotionsService.createPromo({ ...basePayload, applyToAllEvents: true }, userId),
    ).rejects.toMatchObject({ statusCode: 400 });

    expect(promotionsRepository.create).not.toHaveBeenCalled();
  });

  it.each([
    ['ended by end_time', { end_time: pastEnd, start_time: pastStart }],
    ['COMPLETED status', { status: 'COMPLETED', end_time: futureEnd }],
    ['PENDING_REVIEW status', { status: 'PENDING_REVIEW', approval_status: 'PENDING' }],
    ['DRAFT status', { status: 'DRAFT', approval_status: 'DRAFT' }],
    ['PENDING approval_status', { approval_status: 'PENDING' }],
    ['PRIVATE visibility', { visibility: 'PRIVATE' }],
    ['HIDDEN_BY_ORGANIZER display_state', { display_state: 'HIDDEN_BY_ORGANIZER' }],
    ['SUSPENDED_BY_ADMIN display_state', { display_state: 'SUSPENDED_BY_ADMIN' }],
    ['ENDED sales_status', { sales_status: 'ENDED' }],
  ])('rejects creating promo for %s event', async (_label, override) => {
    promotionsRepository.findEventsByIds.mockResolvedValue([{ ...eligibleEvent, ...override }]);

    await expect(
      promotionsService.createPromo({ ...basePayload, eventIds: [eligibleEvent.id] }, userId),
    ).rejects.toMatchObject({ statusCode: 400 });

    expect(promotionsRepository.create).not.toHaveBeenCalled();
  });

  it('filters getAvailablePromosForPublicEvent to only Active unexpired promos', async () => {
    const activePromo = {
      id: 'promo-active',
      code: 'VALID20',
      is_active: true,
      start_time: pastStart,
      end_time: futureEnd,
      used_count: 1,
      usage_limit: 10,
    };
    const expiredPromo = {
      id: 'promo-expired',
      code: 'EXPIRED',
      is_active: true,
      start_time: pastStart,
      end_time: pastEnd,
      used_count: 0,
      usage_limit: 10,
    };
    const nullDatePromo = {
      id: 'promo-null',
      code: 'PROMO_EC13_1793110779196',
      is_active: true,
      start_time: null,
      end_time: null,
      used_count: 3,
      usage_limit: 10,
    };
    promotionsRepository.findAvailableForPublicEvent.mockResolvedValue([
      activePromo,
      expiredPromo,
      nullDatePromo,
    ]);

    const result = await promotionsService.getAvailablePromosForPublicEvent('event-1', userId);
    expect(promotionsRepository.findAvailableForPublicEvent).toHaveBeenCalledWith('event-1', userId);
    expect(result.map((p) => p.code)).toEqual(['VALID20']);
  });

  it('allows validatePromoForPublicEvent on first use and blocks repeat use by the same user', async () => {
    const validPromo = {
      id: 'promo-1',
      code: 'CUOITHANGSALE',
      is_active: true,
      start_time: pastStart,
      end_time: futureEnd,
      used_count: 1,
      usage_limit: 100,
      min_order_value: 0,
    };
    promotionsRepository.findByCodeForPublicEvent.mockResolvedValue(validPromo);

    promotionsRepository.hasUserUsedPromo.mockResolvedValueOnce(false);
    const firstTry = await promotionsService.validatePromoForPublicEvent(
      'event-1',
      { code: 'CUOITHANGSALE', subtotal: 150000 },
      userId,
    );
    expect(firstTry.code).toBe('CUOITHANGSALE');

    promotionsRepository.hasUserUsedPromo.mockResolvedValueOnce(true);
    await expect(
      promotionsService.validatePromoForPublicEvent(
        'event-1',
        { code: 'CUOITHANGSALE', subtotal: 150000 },
        userId,
      ),
    ).rejects.toMatchObject({ statusCode: 400 });
  });

  it('rejects creating promo when start_time is in the past', async () => {
    await expect(
      promotionsService.createPromo(
        {
          ...basePayload,
          applyToAllEvents: true,
          start_time: new Date(Date.now() - 5 * 60 * 1000).toISOString(),
          end_time: futureEnd,
        },
        userId,
      ),
    ).rejects.toMatchObject({
      statusCode: 400,
      message: 'Thời gian bắt đầu phải từ thời điểm hiện tại trở đi, không được trong quá khứ.',
    });

    expect(promotionsRepository.create).not.toHaveBeenCalled();
  });

  it('rejects creating promo when end_time is before or equal to start_time', async () => {
    await expect(
      promotionsService.createPromo(
        {
          ...basePayload,
          applyToAllEvents: true,
          start_time: futureStart,
          end_time: futureStart,
        },
        userId,
      ),
    ).rejects.toMatchObject({
      statusCode: 400,
      message: 'Thời gian kết thúc phải sau thời gian bắt đầu.',
    });

    expect(promotionsRepository.create).not.toHaveBeenCalled();
  });

  it('allows creating promo starting at the current minute when end_time is later', async () => {
    const currentMinute = new Date();
    currentMinute.setSeconds(0, 0);
    promotionsRepository.countEligibleEventsByOrganizer.mockResolvedValue(1);

    const result = await promotionsService.createPromo(
      {
        ...basePayload,
        applyToAllEvents: true,
        start_time: currentMinute.toISOString(),
        end_time: futureEnd,
      },
      userId,
    );

    expect(result.id).toBe('promo-1');
    expect(promotionsRepository.create).toHaveBeenCalledTimes(1);
  });

  it('allows updating promo without modifying an already-past start_time, but rejects changing start_time into the past', async () => {
    const existingPromo = {
      id: 'promo-1',
      organizer_id: organizerId,
      start_time: pastStart,
      end_time: futureStart,
      discount_type: 'PERCENTAGE',
    };
    subscriptionGuard.assertActivePlan.mockResolvedValue({ promo_code_enabled: true });
    promotionsRepository.findById.mockResolvedValue(existingPromo);
    promotionsRepository.update.mockImplementation(async (id, data) => ({ id, ...data }));

    const unchangedMinute = new Date(pastStart);
    unchangedMinute.setSeconds(0, 0);

    const updated = await promotionsService.updatePromo(
      'promo-1',
      {
        start_time: unchangedMinute.toISOString(),
        end_time: futureEnd,
      },
      userId,
    );
    expect(updated.end_time).toBe(futureEnd);

    await expect(
      promotionsService.updatePromo(
        'promo-1',
        {
          start_time: new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString(),
          end_time: futureEnd,
        },
        userId,
      ),
    ).rejects.toMatchObject({ statusCode: 400 });
  });
});
