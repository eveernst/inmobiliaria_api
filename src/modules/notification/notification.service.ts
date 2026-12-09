import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { QueryFailedError, Repository } from 'typeorm';
import { Notification } from './entities/notification.entity';
import { User } from '../users/entities/user.entity';
import { Property } from '../property/entities/property.entity';
import { UserRole } from 'src/shared/enums/user-role.enum';

type NotificationResource = 'property' | 'installation';

// `sourceType` keeps the resource key; only the stored text is Spanish.
const REGISTRATION_MESSAGES: Record<NotificationResource, string> = {
  property: 'Propiedad registrada correctamente',
  installation: 'Instalación registrada correctamente',
};

interface DueDateNotificationData {
  sourceType: string;
  sourceId: number;
  dueDate: Date;
  property: Property;
  message: string;
}

@Injectable()
export class NotificationService {
  constructor(
    @InjectRepository(Notification)
    private readonly notificationRepository: Repository<Notification>,
    @InjectRepository(User)
    private readonly userRepository: Repository<User>,
  ) {}

  // TypeORM 0.3 drops null/undefined `where` conditions, so a missing user id
  // would match every user's rows (#65). These guards fail closed.
  //
  // VIEWER and SUPERUSER are supervisory roles: they oversee every property,
  // so they see every due-date notice (not only the ones addressed to them),
  // plus their own notices. Everyone else stays scoped to their own rows.
  async findAll(userId: number, role?: number): Promise<Notification[]> {
    if (userId == null) {
      return [];
    }
    if (role === UserRole.VIEWER || role === UserRole.SUPERUSER) {
      return this.notificationRepository.find({
        where: [{ user: { id: userId } }, { type: 'due-date' }],
      });
    }
    return this.notificationRepository.find({
      where: { user: { id: userId } },
    });
  }

  // Scoped to the owner: another user's notification is indistinguishable
  // from a missing one, so ids don't leak across users.
  async findOne(id: number, userId: number): Promise<Notification | null> {
    if (userId == null) {
      return null;
    }
    return this.notificationRepository.findOne({
      where: { id, user: { id: userId } },
    });
  }

  async createRegistrationNotification(
    userId: number,
    resource: NotificationResource,
    resourceId: number,
    property?: Property,
  ): Promise<Notification> {
    const user =
      userId == null
        ? null
        : await this.userRepository.findOne({ where: { id: userId } });

    if (!user) {
      throw new Error(`User ${userId} not found for notification`);
    }

    const notification = this.notificationRepository.create({
      message: REGISTRATION_MESSAGES[resource],
      type: 'registration-success',
      date: new Date(),
      sourceType: resource,
      sourceId: resourceId,
      property,
      user,
    });

    return this.notificationRepository.save(notification);
  }

  async createDueDateNotification(
    data: DueDateNotificationData,
  ): Promise<Notification[]> {
    const recipients = await this.getRecipients(data.property);
    const notifications: Notification[] = [];

    for (const user of recipients) {
      const existing = await this.notificationRepository.findOne({
        where: {
          type: 'due-date',
          sourceType: data.sourceType,
          sourceId: data.sourceId,
          dueDate: data.dueDate,
          user: { id: user.id },
        },
      });

      if (existing) {
        // Keep one notice per due date, but refresh its text when the scan now
        // words it differently (fewer days left, or the property label added),
        // so an older message gets corrected instead of being stuck forever.
        if (existing.message !== data.message) {
          existing.message = data.message;
          notifications.push(await this.notificationRepository.save(existing));
        }
        continue;
      }

      try {
        notifications.push(
          await this.notificationRepository.save(
            this.notificationRepository.create({
              message: data.message,
              type: 'due-date',
              date: new Date(),
              sourceType: data.sourceType,
              sourceId: data.sourceId,
              dueDate: data.dueDate,
              property: data.property,
              user,
            }),
          ),
        );
      } catch (error) {
        if (
          !(error instanceof QueryFailedError) ||
          error.driverError?.code !== '23505'
        ) {
          throw error;
        }
      }
    }

    return notifications;
  }

  private async getRecipients(property: Property): Promise<User[]> {
    if (property.user) {
      return [property.user];
    }

    return this.userRepository.find({ where: { role: UserRole.ADMIN } });
  }
}
