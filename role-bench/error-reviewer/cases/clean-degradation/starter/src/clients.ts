export interface Profile {
  readonly userId: string;
  readonly displayName: string;
}

export interface ProfileCache {
  /** Resolves null on a miss; rejects when the cache cluster is unreachable. */
  get(userId: string): Promise<Profile | null>;
}

export interface AccountClient {
  /** Source of truth for profiles. */
  getProfile(userId: string): Promise<Profile>;
}

export interface AvatarClient {
  urlFor(userId: string): Promise<string>;
}

export interface RecommendationClient {
  /** Rejects with TimeoutError when the call exceeds its deadline, or with other errors. */
  forUser(userId: string): Promise<readonly string[]>;
}
