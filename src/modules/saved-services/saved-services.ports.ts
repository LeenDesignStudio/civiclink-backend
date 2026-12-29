import type { ServiceDto } from '../civic/civic.dto.js';

/** See Follows `TxRunner`. Production `withTx` uses Serializable isolation. */
export type TxRunner = <T>(
  fn: (tx: unknown) => Promise<T>,
  options?: { isolation?: 'Serializable' | 'ReadCommitted' },
) => Promise<T>;

export interface SavedServicesStore {
  /** The service when it is ACTIVE, else null. */
  findActiveService(serviceId: string): Promise<ServiceDto | null>;
  isSaved(userId: string, serviceId: string, tx?: unknown): Promise<boolean>;
  countOwned(userId: string, tx?: unknown): Promise<number>;
  insert(userId: string, serviceId: string, tx?: unknown): Promise<void>;
  delete(userId: string, serviceId: string): Promise<boolean>;
  /** Active services the resident saved, newest save first. */
  listOwned(userId: string, limit: number): Promise<ServiceDto[]>;
}
