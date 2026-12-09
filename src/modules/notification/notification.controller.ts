import {
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  NotFoundException,
  Param,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import { Request } from 'express';
import { NotificationService } from './notification.service';
import { NotificationScheduler } from './notification.scheduler';
import { GenericResponse } from 'src/shared/generic-response.dto';
import { plainToInstance } from 'class-transformer';
import { ReadNotificationDto } from './dtos/read-notification.dto';
import { JwtAuthGuard } from 'src/shared/guards/jwt-auth.guard';
import { RolesGuard } from 'src/shared/guards/roles.guard';
import { Roles } from 'src/shared/decorators/roles.decorator';
import { UserRole } from 'src/shared/enums/user-role.enum';

// Notifications are system-generated (see issue #7), so there are no
// create/update/delete endpoints here. The only write endpoint is the
// SUPERUSER-only manual trigger below, which re-runs the same scheduled
// due-date scan on demand (e.g. when the host's cron has not fired).
type AuthenticatedRequest = Request & { user: { id: number; role: number } };

@Controller('notification')
@UseGuards(JwtAuthGuard, RolesGuard)
export class NotificationController {
  constructor(
    private readonly notificationService: NotificationService,
    private readonly notificationScheduler: NotificationScheduler,
  ) {}

  // Manually re-runs the daily due-date scan (NotificationScheduler.
  // createDueDateNotifications). Deduplication makes repeated runs safe.
  // Restricted to SUPERUSER because it writes notifications for every user.
  @Post('run-due-check')
  @Roles(UserRole.SUPERUSER)
  @HttpCode(HttpStatus.OK)
  async runDueCheck(): Promise<{ message: string }> {
    await this.notificationScheduler.createDueDateNotifications();
    return { message: 'Due-date notification scan executed.' };
  }

  @Get()
  async findAll(
    @Req() request: AuthenticatedRequest,
  ): Promise<ReadNotificationDto[]> {
    const notifications = await this.notificationService.findAll(
      request.user.id,
      request.user.role,
    );
    return plainToInstance(ReadNotificationDto, notifications, {
      excludeExtraneousValues: true,
    });
  }

  @Get(':id')
  async findOne(
    @Param('id') id: number,
    @Req() request: AuthenticatedRequest,
  ): Promise<GenericResponse<ReadNotificationDto>> {
    const notification = await this.notificationService.findOne(
      id,
      request.user.id,
    );
    if (!notification) {
      throw new NotFoundException('Notification not found');
    }
    const response = plainToInstance(ReadNotificationDto, notification, {
      excludeExtraneousValues: true,
    });
    return new GenericResponse<ReadNotificationDto>(response);
  }
}
