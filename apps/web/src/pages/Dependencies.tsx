import { useMemo } from 'react';
import { Background, Controls, ReactFlow, type Edge, type Node } from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import { Title2 } from '@fluentui/react-components';
import { Loadable, useTeamQuery } from '../hooks';
import { formatDate, type DependencyResponse, type ScheduleResponse } from '../types';

export function buildDependencyGraph(
  schedule: ScheduleResponse,
  dependencies: DependencyResponse[]
): { nodes: Node[]; edges: Edge[] } {
  const critical = new Set(schedule.criticalPath);
  const style = (id: string, late: boolean) => ({
    border: `2px solid ${critical.has(id) ? '#c50f1f' : late ? '#bc4b09' : '#8a8886'}`,
    borderRadius: 6,
    padding: 6,
    fontSize: 12,
    width: 200
  });
  const dependencyNodes: Node[] = dependencies.map((dependency, index) => ({
    id: dependency.id,
    position: { x: 0, y: index * 110 },
    data: { label: `${dependency.name} · forecast ${formatDate(dependency.forecastDate)}` },
    style: style(dependency.id, dependency.status === 'LATE')
  }));
  const workNodes: Node[] = schedule.items
    .filter((item) => item.isEpicWork)
    .map((item, index) => ({
      id: item.workItemId,
      position: { x: 320, y: index * 90 },
      data: {
        label: `${item.workItemId} · ${item.employeeName ?? 'unstaffed'} · finish ${formatDate(item.finishDate)}`
      },
      style: style(item.workItemId, item.isLate)
    }));
  const edges: Edge[] = schedule.items.flatMap((item) =>
    item.waitingOn.map((source) => ({
      id: `${source}->${item.workItemId}`,
      source,
      target: item.workItemId,
      animated: critical.has(source) && critical.has(item.workItemId)
    }))
  );
  return { nodes: [...dependencyNodes, ...workNodes], edges };
}

export function DependenciesPage() {
  const schedule = useTeamQuery<ScheduleResponse>('schedule');
  const dependencies = useTeamQuery<DependencyResponse[]>('dependencies');
  const graph = useMemo(
    () => (schedule.data && dependencies.data ? buildDependencyGraph(schedule.data, dependencies.data) : undefined),
    [schedule.data, dependencies.data]
  );
  return (
    <section aria-labelledby="dependencies-title">
      <Title2 as="h1" id="dependencies-title">
        Dependencies and critical path
      </Title2>
      <Loadable query={schedule}>
        {(data) => (
          <p>
            Earliest completion {formatDate(data.completionDate)}; critical path:{' '}
            {data.criticalPath.join(' → ') || 'none'}. Red borders mark the critical path, amber marks late items.
          </p>
        )}
      </Loadable>
      {graph && (
        <div
          style={{ height: 520, border: '1px solid #e1dfdd' }}
          role="img"
          aria-label="Dependency map of epic work items and external dependencies"
        >
          <ReactFlow nodes={graph.nodes} edges={graph.edges} fitView nodesDraggable={false}>
            <Background />
            <Controls showInteractive={false} />
          </ReactFlow>
        </div>
      )}
    </section>
  );
}
