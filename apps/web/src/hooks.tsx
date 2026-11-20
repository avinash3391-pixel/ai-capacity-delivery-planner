import { createContext, useContext, type ReactNode } from 'react';
import { MessageBar, MessageBarBody, Spinner } from '@fluentui/react-components';
import { useQuery } from '@tanstack/react-query';
import { TEAM_ID, type ApiClient } from './api';

const ApiContext = createContext<ApiClient | undefined>(undefined);

export function ApiProvider({ client, children }: { client: ApiClient; children: ReactNode }) {
  return <ApiContext.Provider value={client}>{children}</ApiContext.Provider>;
}

export function useApi(): ApiClient {
  const client = useContext(ApiContext);
  if (!client) throw new Error('ApiProvider is missing.');
  return client;
}

/** GET a team-scoped resource, e.g. useTeamQuery('capacity'). */
export function useTeamQuery<T>(resource: string, params: Record<string, string | undefined> = {}) {
  const api = useApi();
  const search = new URLSearchParams(
    Object.entries(params).filter((entry): entry is [string, string] => Boolean(entry[1]))
  ).toString();
  const path = `/v1/teams/${TEAM_ID}/${resource}${search ? `?${search}` : ''}`;
  return useQuery({ queryKey: [path], queryFn: () => api.get<T>(path) });
}

export function Loadable<T>({
  query,
  children
}: {
  query: { data?: T; error: unknown; isLoading: boolean };
  children: (data: T) => ReactNode;
}) {
  if (query.isLoading) return <Spinner label="Loading planning data" />;
  if (query.error) {
    return (
      <MessageBar intent="error">
        <MessageBarBody>{query.error instanceof Error ? query.error.message : 'Request failed.'}</MessageBarBody>
      </MessageBar>
    );
  }
  return query.data === undefined ? null : <>{children(query.data)}</>;
}
