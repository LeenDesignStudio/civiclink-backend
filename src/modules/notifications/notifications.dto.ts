import type {
  DeliveryStatus,
  NotificationCategory,
  NotificationChannel,
  NotificationPriority,
  NotificationTopic,
  NotificationType,
} from '../../generated/prisma/enums.js';

export interface NotificationDto {
  id: string;
  userId: string;
  type: NotificationType;
  title: string;
  body: string;
  link: string | null;
  sourceRef: string;
  topic: NotificationTopic | null;
  priority: NotificationPriority;
  sourceUrl: string | null;
  jurisdictionId: string | null;
  readAt: Date | null;
  deletedAt: Date | null;
  createdAt: Date;
}

/** Summary tiles on the Notices page. Deleted notices are not counted. */
export interface NotificationCounts {
  /** Not read yet. */
  unread: number;
  /** Notices that link to an official source (sourceUrl set). */
  sourceBased: number;
  /** Notices the resident has read. */
  reviewed: number;
}

export interface PreferenceDto {
  category: NotificationCategory;
  channel: NotificationChannel;
  enabled: boolean;
}

export interface DeliveryDto {
  id: string;
  notificationId: string;
  userId: string;
  channel: NotificationChannel;
  status: DeliveryStatus;
  dedupeKey: string;
  providerMessageId: string | null;
  attempts: number;
  error: string | null;
  sentAt: Date | null;
  openedAt: Date | null;
  clickedAt: Date | null;
}

export interface FollowerRow {
  userId: string;
  email: string;
}

export interface DeliveryContext {
  delivery: DeliveryDto;
  notification: NotificationDto;
  email: string | null;
  pushTokens: string[];
}
