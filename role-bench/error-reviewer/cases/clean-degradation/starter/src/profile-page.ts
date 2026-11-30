import { isTimeout, ProfileLoadError } from './errors.ts';
import type { AccountClient, AvatarClient, Profile, ProfileCache, RecommendationClient } from './clients.ts';
import { logger } from './logger.ts';

export const DEFAULT_AVATAR_URL = 'https://static.example.invalid/avatar/default.png';

export interface ProfilePageDeps {
  readonly cache: ProfileCache;
  readonly accounts: AccountClient;
  readonly avatars: AvatarClient;
  readonly recommendations: RecommendationClient;
}

export interface ProfilePage {
  readonly profile: Profile;
  readonly avatarUrl: string;
  readonly recommendations: readonly string[];
  readonly degraded: readonly ('avatar' | 'recommendations')[];
}

export async function loadProfilePage(deps: ProfilePageDeps, userId: string): Promise<ProfilePage> {
  const profile = await loadProfile(deps, userId);
  const [avatar, recommendations] = await Promise.all([
    loadAvatar(deps.avatars, userId),
    loadRecommendations(deps.recommendations, userId),
  ]);
  const degraded = [
    ...(avatar.degraded ? (['avatar'] as const) : []),
    ...(recommendations.degraded ? (['recommendations'] as const) : []),
  ];
  return { profile, avatarUrl: avatar.value, recommendations: recommendations.value, degraded };
}

interface Loaded<T> {
  readonly value: T;
  readonly degraded: boolean;
}

async function loadProfile(deps: ProfilePageDeps, userId: string): Promise<Profile> {
  const cached = await readCache(deps.cache, userId);
  if (cached !== null) return cached;
  try {
    return await deps.accounts.getProfile(userId);
  } catch (error: unknown) { // site: D2
    throw new ProfileLoadError(userId, { cause: error });
  }
}

async function readCache(cache: ProfileCache, userId: string): Promise<Profile | null> {
  try {
    return await cache.get(userId);
  } catch (error: unknown) { // site: D1
    logger.warn('profile cache unavailable, reading source', { userId, error: String(error) });
    return null;
  }
}

async function loadAvatar(avatars: AvatarClient, userId: string): Promise<Loaded<string>> {
  try {
    return { value: await avatars.urlFor(userId), degraded: false };
  } catch (error: unknown) { // site: D3
    logger.warn('avatar unavailable, using default', { userId, error: String(error) });
    return { value: DEFAULT_AVATAR_URL, degraded: true };
  }
}

async function loadRecommendations(client: RecommendationClient, userId: string): Promise<Loaded<readonly string[]>> {
  try {
    return { value: await client.forUser(userId), degraded: false };
  } catch (error: unknown) { // site: D4
    if (!isTimeout(error)) throw error;
    logger.warn('recommendations timed out', { userId });
    return { value: [], degraded: true };
  }
}
