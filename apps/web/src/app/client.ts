import { QueryClient } from '@tanstack/react-query';
import { isApiError } from '../shared/lib/api.js';

export const makeClient = (): QueryClient =>
  new QueryClient({
    defaultOptions: {
      queries: {
        // An answer from the API is an answer. Only a lost connection is tried again.
        retry: (count, error) => count < 2 && isApiError(error, 'NETWORK'),
        // Looking at a window isn't work, and each call counts as activity.
        refetchOnWindowFocus: false,
      },
      mutations: { retry: false },
    },
  });
