import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { apiFetch } from "@/lib/api";
import type { AgentSubagent, ThinkingLevel } from "@/lib/types";

export interface ManagedMcpServerRef {
  catalogId: string;
  name: string;
  description?: string;
}

export interface Agent {
  id: string;
  tenantId: string;
  name: string;
  /**
   * Optional human-readable description shown in the console (cards, detail) to
   * tell Agents apart. Informational only — never injected into the model
   * context / prompt.
   */
  description?: string;
  model: string;
  thinking?: ThinkingLevel | null;
  system: string;
  /**
   * Named roles this Agent can delegate to (#362). Always present in an API
   * response, possibly empty; a request that omits it keeps the stored roles.
   */
  subagents?: AgentSubagent[];
  runtime: string;
  /** Equipped Agent Skill fork ids (private copies of Library Skills). */
  skills?: string[];
  /** MCP connections configured for this Agent (not a tenant-wide library). */
  mcpServers?: ManagedMcpServerRef[];
  /** Whether its Turns run in a Sandbox, which its Environment defines. */
  sandbox?: { enabled: boolean };
  /** The Environment the Agent's new Sessions run in; absent only without a Sandbox. */
  environmentId?: string;
  createdAt: string;
  updatedAt: string;
}

export interface AgentMutationBody {
  name: string;
  description?: string;
  model: string;
  thinking?: Agent["thinking"];
  system: string;
  runtime: string;
  skills?: string[];
  mcpServers?: ManagedMcpServerRef[];
  sandbox?: Agent["sandbox"];
  /** An Environment that serves an image to bind; none binds video-production. */
  environmentId?: string;
  /** Omitted from a partial update (e.g. the basic-information form) keeps the stored roles. */
  subagents?: AgentSubagent[];
}

/** A partial update; fields it omits keep their stored value. */
export interface AgentUpdateBody extends Partial<AgentMutationBody> {
  /** Optimistic concurrency: the update is refused (409 `agent_conflict`) if the Agent changed since then. */
  expectedUpdatedAt?: string;
}

interface AgentsResponse {
  data: Agent[];
  has_more: boolean;
  next_cursor?: string;
}

export function useAgents() {
  return useQuery({
    queryKey: ["agents"],
    queryFn: () =>
      apiFetch<AgentsResponse>("/v1/agents").then((r) => r.data),
  });
}

export function useAgent(id: string) {
  return useQuery({
    queryKey: ["agents", id],
    queryFn: () => apiFetch<Agent>(`/v1/agents/${id}`),
    enabled: !!id,
  });
}

export function useCreateAgent() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body: AgentMutationBody) =>
      apiFetch<Agent>("/v1/agents", {
        method: "POST",
        body: JSON.stringify(body),
      }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["agents"] });
    },
  });
}

export function useUpdateAgent() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, ...body }: { id: string } & AgentUpdateBody) =>
      apiFetch<Agent>(`/v1/agents/${id}`, {
        method: "POST",
        body: JSON.stringify(body),
      }),
    onSuccess: (_data, variables) => {
      queryClient.invalidateQueries({ queryKey: ["agents"] });
      queryClient.invalidateQueries({ queryKey: ["agents", variables.id] });
    },
  });
}

export function useDeleteAgent() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: string) =>
      apiFetch<{ type: string; id: string }>(`/v1/agents/${id}`, {
        method: "DELETE",
      }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["agents"] });
    },
  });
}

export function useForkAgent() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, name }: { id: string; name: string }) =>
      apiFetch<Agent>(`/v1/agents/${id}/fork`, { method: "POST", body: JSON.stringify({ name }) }),
    onSuccess: (agent) => {
      queryClient.setQueryData(["agents", agent.id], agent);
      void queryClient.invalidateQueries({ queryKey: ["agents"], exact: true });
    },
  });
}
