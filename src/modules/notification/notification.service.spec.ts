import { QueryFailedError, Repository } from 'typeorm';
import { NotificationService } from './notification.service';
import { Notification } from './entities/notification.entity';
import { User } from '../users/entities/user.entity';
import { Property } from '../property/entities/property.entity';

describe('NotificationService', () => {
  const notificationRepository = {
    create: jest.fn(),
    save: jest.fn(),
    findOne: jest.fn(),
    find: jest.fn(),
  } as unknown as jest.Mocked<Repository<Notification>>;
  const userRepository = {
    findOne: jest.fn(),
    find: jest.fn(),
  } as unknown as jest.Mocked<Repository<User>>;
  const service = new NotificationService(
    notificationRepository,
    userRepository,
  );

  beforeEach(() => {
    jest.clearAllMocks();
  });

  describe('scoping reads to the owner', () => {
    it('findAll returns only the given user notifications', async () => {
      notificationRepository.find.mockResolvedValue([]);

      await service.findAll(1);
      await service.findAll(2);

      expect(notificationRepository.find).toHaveBeenNthCalledWith(1, {
        where: { user: { id: 1 } },
      });
      expect(notificationRepository.find).toHaveBeenNthCalledWith(2, {
        where: { user: { id: 2 } },
      });
    });

    // VIEWER (2) and SUPERUSER (3) oversee every property, so they also get
    // every due-date notice, on top of their own rows.
    it.each([2, 3])(
      'findAll(role %p) also returns every due-date notice',
      async (role) => {
        notificationRepository.find.mockResolvedValue([]);

        await service.findAll(5, role);

        expect(notificationRepository.find).toHaveBeenCalledWith({
          where: [{ user: { id: 5 } }, { type: 'due-date' }],
        });
      },
    );

    it('findOne filters by id and owner', async () => {
      notificationRepository.findOne.mockResolvedValue(null);

      await expect(service.findOne(7, 2)).resolves.toBeNull();

      expect(notificationRepository.findOne).toHaveBeenCalledWith({
        where: { id: 7, user: { id: 2 } },
      });
    });
  });

  // TypeORM 0.3 drops null/undefined `where` conditions (#65): without these
  // guards a missing user id would list or load every user's notifications.
  describe('missing user id', () => {
    it.each([undefined, null])('findAll(%p) returns nothing', async (id) => {
      await expect(service.findAll(id as number)).resolves.toEqual([]);

      expect(notificationRepository.find).not.toHaveBeenCalled();
    });

    it.each([undefined, null])('findOne(7, %p) returns null', async (id) => {
      await expect(service.findOne(7, id as number)).resolves.toBeNull();

      expect(notificationRepository.findOne).not.toHaveBeenCalled();
    });

    it.each([undefined, null])(
      'createRegistrationNotification(%p) does not pick the first user',
      async (id) => {
        userRepository.findOne.mockResolvedValue({ id: 1 } as User);

        await expect(
          service.createRegistrationNotification(id as number, 'property', 11),
        ).rejects.toThrow('not found');

        expect(userRepository.findOne).not.toHaveBeenCalled();
        expect(notificationRepository.save).not.toHaveBeenCalled();
      },
    );
  });

  it('creates a registration notification for the acting user', async () => {
    const user = { id: 7 } as User;
    const property = { id: 11 } as Property;
    const notification = { id: 1 } as Notification;
    userRepository.findOne.mockResolvedValue(user);
    notificationRepository.create.mockReturnValue(notification);
    notificationRepository.save.mockResolvedValue(notification);

    await expect(
      service.createRegistrationNotification(7, 'property', 11, property),
    ).resolves.toBe(notification);

    expect(notificationRepository.create).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'registration-success',
        sourceType: 'property',
        sourceId: 11,
        property,
        user,
      }),
    );
  });

  it.each([
    ['property', 'Propiedad registrada correctamente'],
    ['installation', 'Instalación registrada correctamente'],
  ] as const)(
    'words the %s registration notice in Spanish (#77)',
    async (resource, message) => {
      userRepository.findOne.mockResolvedValue({ id: 7 } as User);
      notificationRepository.create.mockReturnValue({} as Notification);
      notificationRepository.save.mockResolvedValue({} as Notification);

      await service.createRegistrationNotification(7, resource, 11);

      expect(notificationRepository.create).toHaveBeenCalledWith(
        expect.objectContaining({ message, sourceType: resource }),
      );
    },
  );

  it('does not duplicate a due-date notification when the text is unchanged', async () => {
    const property = { id: 11, user: { id: 7 } } as Property;
    const dueDate = new Date('2026-10-01T00:00:00.000Z');
    notificationRepository.findOne.mockResolvedValue({
      id: 1,
      message: 'Vence el contrato en 7 días',
    } as Notification);

    await expect(
      service.createDueDateNotification({
        sourceType: 'rented-contract',
        sourceId: 22,
        dueDate,
        property,
        message: 'Vence el contrato en 7 días',
      }),
    ).resolves.toEqual([]);

    expect(notificationRepository.save).not.toHaveBeenCalled();
  });

  it('refreshes the stored text when the due-date message changed', async () => {
    const property = { id: 11, user: { id: 7 } } as Property;
    const dueDate = new Date('2026-10-01T00:00:00.000Z');
    const updatedMessage =
      'Vence el contrato de alquiler mañana (Av. Siempreviva 742, Springfield)';
    notificationRepository.findOne.mockResolvedValue({
      id: 1,
      message: 'Vence el contrato de alquiler en 7 días',
    } as Notification);
    notificationRepository.save.mockImplementation(
      async (notice) => notice as Notification,
    );

    const result = await service.createDueDateNotification({
      sourceType: 'rented-contract',
      sourceId: 22,
      dueDate,
      property,
      message: updatedMessage,
    });

    expect(notificationRepository.save).toHaveBeenCalledWith(
      expect.objectContaining({ id: 1, message: updatedMessage }),
    );
    expect(result).toHaveLength(1);
  });

  it('ignores a concurrent duplicate rejected by the unique index', async () => {
    const property = { id: 11, user: { id: 7 } } as Property;
    const dueDate = new Date('2026-10-01T00:00:00.000Z');
    const duplicateError = new QueryFailedError(
      'INSERT',
      [],
      new Error('duplicate'),
    );
    Object.defineProperty(duplicateError, 'driverError', {
      value: { code: '23505' },
    });
    notificationRepository.findOne.mockResolvedValue(null);
    notificationRepository.create.mockReturnValue({} as Notification);
    notificationRepository.save.mockRejectedValue(duplicateError);

    await expect(
      service.createDueDateNotification({
        sourceType: 'rented-contract',
        sourceId: 22,
        dueDate,
        property,
        message: 'Vence el contrato en 7 días',
      }),
    ).resolves.toEqual([]);
  });
});
