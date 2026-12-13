import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../database/prisma.service';
import { persistAccountMetrics } from './analytics-persistence';
import { redactProviderSecrets } from './social-http.client';
import { IntegrationError, UpstreamHttpError, indicatesRevocation, type SocialProduct } from './integrations.types';
import {
  listSpotifyPlaylists,
  readSpotifyProfile,
  readSpotifyRecentlyPlayed,
  readSpotifySavedAlbums,
  readSpotifySavedTracks,
  readSpotifyTop,
  type SpotifyArtist,
  type SpotifyPlaylist,
  type SpotifyTrack,
} from './spotify.adapter';
import {
  METRIC_LABELS,
  type InsightsDetailGroup,
  type InsightsRange,
  type InsightsResult,
  type MetricValue,
  type UnsupportedMetric,
} from './meta-insights.service';

/**
 * Spotify insights — intentionally NOT an Instagram-style analytics model.
 *
 * The general Spotify Web API exposes the listener's own library and
 * listening inventory. It does NOT expose artist analytics: stream counts,
 * monthly listeners, listener demographics, geography and revenue belong to
 * Spotify for Artists, which has no public API. Every one of those is listed
 * in `unsupported` with that exact explanation instead of being invented.
 *
 * Retrieved data:
 *  - profile (display name/country/product) is used for the connected account,
 *  - playlists, saved tracks and saved albums (library inventory counts),
 *  - the person's top artists/tracks (content names, presentation only),
 *  - a bounded recent-play sample (count only; listening history is not
 *    returned to the browser beyond the aggregate count).
 */

const SPOTIFY_AGGREGATIONS: Record<string, string> = {
  playlists: 'latest',
  savedTracks: 'latest',
  savedAlbums: 'latest',
  profileFollowers: 'latest',
  recentlyPlayed: 'latest',
};

export interface SpotifySyncAccount {
  id: string;
  workspaceId: string;
  providerId: string;
  providerAccountId: string;
  displayName: string;
  product: SocialProduct;
}

@Injectable()
export class SpotifyInsightsService {
  constructor(private readonly prisma: PrismaService) {}

  async syncAccount(
    account: SpotifySyncAccount,
    accessToken: string,
    range: InsightsRange,
  ): Promise<InsightsResult> {
    const metrics = new Map<string, MetricValue>();
    const unsupported: UnsupportedMetric[] = [];
    const details: InsightsDetailGroup[] = [];

    const attempt = async <T>(key: string, fn: () => Promise<T>): Promise<T | null> => {
      try {
        return await fn();
      } catch (error) {
        if (isUnauthorized(error)) {
          throw new IntegrationError(
            'REVOKED_PERMISSION',
            'Spotify no longer grants access to this account. Please reconnect it.',
            409,
          );
        }
        unsupported.push({ key, reason: safeReason(error) });
        return null;
      }
    };

    const profile = await attempt('profileFollowers', () => readSpotifyProfile(accessToken));
    if (profile?.followers?.total !== undefined) {
      metrics.set('profileFollowers', { key: 'profileFollowers', value: profile.followers.total });
    } else if (profile) {
      unsupported.push({
        key: 'profileFollowers',
        reason: 'Spotify did not return a follower total for this profile',
      });
    }

    const playlists = await attempt('playlists', () => listSpotifyPlaylists(accessToken, 50));
    if (playlists) {
      metrics.set('playlists', {
        key: 'playlists',
        value: playlists.total ?? playlists.items?.length ?? 0,
      });
      const names = (playlists.items ?? [])
        .map((playlist) => playlistLabel(playlist))
        .filter((name): name is string => Boolean(name))
        .slice(0, 20);
      if (names.length) details.push({ label: 'Playlists (first 20)', items: names });
    }

    const savedTracks = await attempt('savedTracks', () => readSpotifySavedTracks(accessToken));
    if (savedTracks) {
      metrics.set('savedTracks', {
        key: 'savedTracks',
        value: savedTracks.total ?? savedTracks.items?.length ?? 0,
      });
    }

    const savedAlbums = await attempt('savedAlbums', () => readSpotifySavedAlbums(accessToken));
    if (savedAlbums) {
      metrics.set('savedAlbums', {
        key: 'savedAlbums',
        value: savedAlbums.total ?? savedAlbums.items?.length ?? 0,
      });
    }

    // `user-follow-read` is deliberately not requested: it is not needed for
    // the listed deliverables and would widen the grant further.
    unsupported.push({
      key: 'followedArtists',
      reason: 'Followed-artist lists require the user-follow-read scope, which this integration does not request',
    });

    const topArtists = await attempt('topArtists', () =>
      readSpotifyTop<SpotifyArtist>(accessToken, 'artists', 'medium_term', 20),
    );
    if (topArtists?.items?.length) {
      details.push({
        label: 'Top artists (last 6 months)',
        items: topArtists.items.map((artist) => artist.name).filter((name): name is string => Boolean(name)),
      });
    }

    const topTracks = await attempt('topTracks', () =>
      readSpotifyTop<SpotifyTrack>(accessToken, 'tracks', 'medium_term', 20),
    );
    if (topTracks?.items?.length) {
      details.push({
        label: 'Top tracks (last 6 months)',
        items: topTracks.items.map(trackLabel).filter((name): name is string => Boolean(name)),
      });
    }

    const recentlyPlayed = await attempt('recentlyPlayed', () => readSpotifyRecentlyPlayed(accessToken, 50));
    if (recentlyPlayed) {
      // A sample size, not a period total: the Web API returns at most the last
      // 50 plays and has no date-range aggregate. Say so in the dimensions.
      metrics.set('recentlyPlayed', {
        key: 'recentlyPlayed',
        value: recentlyPlayed.items?.length ?? 0,
        dimensions: { sampled: 'last 50 plays', window: 'not a period total' },
      });
    }

    // Artist analytics are not a missing permission — they are not exposed by
    // this API at all. Never imply otherwise.
    unsupported.push(
      {
        key: 'artistStreams',
        reason:
          'Spotify does not expose stream counts through the general Web API. Stream counts live in Spotify for Artists, which has no public API.',
      },
      {
        key: 'artistMonthlyListeners',
        reason:
          'Monthly listener counts are only available inside Spotify for Artists, not through the Spotify Web API.',
      },
      {
        key: 'artistAudienceDemographics',
        reason:
          'Listener demographics and geography require Spotify for Artists reporting; the Web API exposes no audience breakdown.',
      },
      {
        key: 'artistRevenue',
        reason:
          'Revenue and royalties require Spotify for Artists (or a distributor report); they are not exposed by the Spotify Web API.',
      },
    );

    const values = [...metrics.values()];
    await persistAccountMetrics(this.prisma, account, range, values, {
      jobType: 'spotify.insights',
      labelFor: (key) => METRIC_LABELS[key] ?? key,
      aggregationFor: (key) => SPOTIFY_AGGREGATIONS[key] ?? 'latest',
      redact: redactProviderSecrets,
      loggerLabel: 'SpotifyInsightsService',
      unsupported,
    });
    return { metrics: values, unsupported, range, ...(details.length ? { details } : {}) };
  }
}

function playlistLabel(playlist: SpotifyPlaylist): string | null {
  const name = playlist.name?.trim();
  if (!name) return null;
  return playlist.tracks?.total !== undefined ? `${name} (${playlist.tracks.total} tracks)` : name;
}

function trackLabel(track: SpotifyTrack): string | null {
  const name = track.name?.trim();
  if (!name) return null;
  const artists = (track.artists ?? [])
    .map((artist) => artist.name)
    .filter((artist): artist is string => Boolean(artist))
    .join(', ');
  return artists ? `${name} — ${artists}` : name;
}

function isUnauthorized(error: unknown): boolean {
  return error instanceof UpstreamHttpError && error.kind === 'AUTH' && error.httpStatus === 401;
}

function safeReason(error: unknown): string {
  if (error instanceof IntegrationError) return error.message;
  if (isUnauthorized(error)) return 'Permission not granted or token expired';
  if (error instanceof UpstreamHttpError) {
    if (error.kind === 'RATE_LIMIT') return 'Rate limited by Spotify — try again later';
    if (error.httpStatus === 403) {
      return 'This Spotify account did not grant the permission for this data (or the app is not approved for it)';
    }
  }
  if (indicatesRevocation(error)) return 'Permission not granted or token expired';
  if (error instanceof Error) return redactProviderSecrets(error.message);
  return 'Unavailable';
}
