import { useQuery, useQueryClient } from '@tanstack/react-query'
import type { QueryClient } from '@tanstack/react-query'
import { createMockDashboardRepository } from './mock-dashboard-repository'
import type { MockDataScenario } from './mock-dashboard-repository'

type WorkspaceRepository = ReturnType<typeof createMockDashboardRepository>
const workspaceRepositories = new WeakMap<QueryClient, Map<MockDataScenario, WorkspaceRepository>>()

function workspaceRepository(client: QueryClient, scenario: MockDataScenario) {
  let repositories = workspaceRepositories.get(client)
  if (!repositories) {
    repositories = new Map()
    workspaceRepositories.set(client, repositories)
  }
  let repository = repositories.get(scenario)
  if (!repository) {
    repository = createMockDashboardRepository(scenario)
    repositories.set(scenario, repository)
  }
  return repository
}

export function useDashboardRepository(requestedScenario: string | null) {
  const client = useQueryClient()
  const scenario: MockDataScenario = requestedScenario === 'empty' || requestedScenario === 'error' ? requestedScenario : 'default'
  return { getRepository: () => workspaceRepository(client, scenario), scenario }
}

export function dashboardSnapshotKey(scenario: MockDataScenario) {
  return ['dashboardSnapshot', scenario] as const
}

export function useDashboardSnapshot(requestedScenario: string | null, refetchInterval: number | false = false, enabled = true) {
  const { getRepository, scenario } = useDashboardRepository(requestedScenario)
  return useQuery({
    queryKey: dashboardSnapshotKey(scenario),
    queryFn: ({ signal }) => getRepository().getSnapshot(signal),
    retry: false,
    enabled,
    refetchInterval,
  })
}
