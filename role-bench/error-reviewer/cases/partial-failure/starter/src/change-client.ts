export interface Change {
  readonly id: string;
  readonly payload: string;
}

export interface ChangeClient {
  /** Reads pending changes for a tenant from the source system. */
  pullChanges(tenantId: string): Promise<readonly Change[]>;
  /** Applies the changes to the target system. Either all changes are applied or the promise rejects. */
  pushChanges(tenantId: string, changes: readonly Change[]): Promise<void>;
}
