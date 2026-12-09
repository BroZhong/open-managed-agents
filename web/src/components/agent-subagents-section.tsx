import { useState } from "react";
import { Pencil, Plus, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { SubagentFormDialog } from "@/components/subagent-form-dialog";
import { ApiError } from "@/lib/api";
import { useUpdateAgent, type Agent } from "@/lib/hooks/use-agents";
import { thinkingLevelLabel } from "@/lib/hooks/use-thinking-options";
import {
  SUBAGENT_LIMITS,
  emptySubagentDraft,
  subagentDraft,
  subagentModelLabel,
  subagentsWire,
  validateSubagentCollection,
  type SubagentDraft,
} from "@/lib/agent-subagents";

const CONFLICT_MESSAGE =
  "This Agent was changed in another window or by another member. Reload the latest configuration before saving.";

function draftsOf(agent: Agent): SubagentDraft[] {
  return (agent.subagents ?? []).map(subagentDraft);
}

/** Whether the page's Agent is a strictly newer version than what this section holds. */
function newer(candidate: string, baseline: string): boolean {
  const next = Date.parse(candidate);
  const current = Date.parse(baseline);
  return Number.isFinite(next) && Number.isFinite(current) ? next > current : candidate !== baseline;
}

/** The roles as loaded, the `updatedAt` a save is conditional on, and the roles that version held. */
function loaded(agent: Agent) {
  return { drafts: draftsOf(agent), baseline: agent.updatedAt, base: JSON.stringify(agent.subagents ?? []) };
}

/**
 * The Agent's named delegation roles (#362). Each role is edited in its own
 * dialog; every add, edit, delete or clear persists immediately with
 * optimistic-concurrency protection (`expectedUpdatedAt`).
 */
export function AgentSubagentsSection({ agent }: { agent: Agent }) {
  const [state, setState] = useState(() => loaded(agent));
  const [editing, setEditing] = useState<{ index: number; draft: SubagentDraft }>();
  const [removing, setRemoving] = useState<number>();
  const [clearing, setClearing] = useState(false);
  const [conflict, setConflict] = useState<string>();
  const [dialogError, setDialogError] = useState<{ message: string; conflict: boolean }>();
  const update = useUpdateAgent();
  const queryClient = useQueryClient();

  // A newer Agent arrived (a refetch, or another section on this page saved).
  // With no dialog open, adopt it. While a dialog is open, keep its draft; if
  // only other fields changed, advance the baseline so saving does not fail
  // with a false conflict. Otherwise the stale baseline stays and the Host
  // refuses the save with 409 agent_conflict. An older version is ignored so
  // a save's stale cache entry cannot undo it.
  if (newer(agent.updatedAt, state.baseline)) {
    if (!editing) {
      setState(loaded(agent));
    } else if (JSON.stringify(agent.subagents ?? []) === state.base) {
      setState((current) => ({ ...current, baseline: agent.updatedAt }));
    }
  }

  const check = validateSubagentCollection(state.drafts);
  const used = check.descriptions.used.toLocaleString("en-US");
  const limit = SUBAGENT_LIMITS.descriptionTotal.toLocaleString("en-US");

  function edit(index: number, draft: SubagentDraft) {
    setConflict(undefined);
    setDialogError(undefined);
    setEditing({ index, draft });
  }

  async function persist(nextDrafts: SubagentDraft[], successMessage: string, inDialog = false): Promise<boolean> {
    setConflict(undefined);
    setDialogError(undefined);
    try {
      const saved = await update.mutateAsync({
        id: agent.id,
        subagents: subagentsWire(nextDrafts),
        expectedUpdatedAt: state.baseline,
      });
      setState(loaded(saved));
      toast.success(successMessage);
      return true;
    } catch (error) {
      if (error instanceof ApiError && error.status === 409 && error.code === "agent_conflict") {
        setConflict(CONFLICT_MESSAGE);
        if (inDialog) setDialogError({ message: CONFLICT_MESSAGE, conflict: true });
        return false;
      }
      const message = error instanceof Error && error.message ? error.message : "Failed to save Subagents";
      if (inDialog) setDialogError({ message, conflict: false });
      toast.error(message);
      return false;
    }
  }

  async function saveRole(draft: SubagentDraft): Promise<boolean> {
    if (!editing) return false;
    const nextDrafts = [...state.drafts];
    if (editing.index >= 0) nextDrafts[editing.index] = draft;
    else nextDrafts.push(draft);
    const saved = await persist(nextDrafts, "Subagent saved", true);
    if (saved) setEditing(undefined);
    return saved;
  }

  function remove(index: number) {
    const nextDrafts = state.drafts.filter((_, position) => position !== index);
    void persist(nextDrafts, "Role deleted");
  }

  function clearAll() {
    void persist([], "Subagents cleared");
  }

  function reload() {
    setConflict(undefined);
    setDialogError(undefined);
    setEditing(undefined);
    // Discard any conflict state; the refetched Agent replaces this baseline.
    setState(loaded(agent));
    void queryClient.invalidateQueries({ queryKey: ["agents", agent.id] });
  }

  return (
    <div id="subagents" className="min-w-0 space-y-4 scroll-mt-20">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-sm font-semibold text-[var(--color-fg)]">Subagents</h2>
          <p className="mt-1 text-xs text-[var(--color-fg-muted)]">
            Named roles this Agent can delegate to with the Agent tool. Each role may pin its own model, thinking level and system instructions; a role never inherits the Agent&rsquo;s system prompt or Agent Files.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button
            variant="outline"
            size="sm"
            disabled={update.isPending || check.roles.used >= SUBAGENT_LIMITS.roles}
            onClick={() => edit(-1, emptySubagentDraft())}
          >
            <Plus className="h-3.5 w-3.5" />Add role
          </Button>
          {state.drafts.length > 0 && (
            <Button variant="ghost" size="sm" disabled={update.isPending} onClick={() => setClearing(true)}>
              Clear all
            </Button>
          )}
        </div>
      </div>

      <p className="text-xs text-[var(--color-fg-muted)]">
        {`${check.roles.used} of ${SUBAGENT_LIMITS.roles} roles · ${used} of ${limit} description characters used`}
      </p>

      {conflict && !editing && (
        <div role="alert" className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800">
          <p>{conflict}</p>
          <button type="button" className="mt-1 underline" onClick={reload}>Reload latest configuration</button>
        </div>
      )}
      {check.roles.overLimit && (
        <p role="alert" className="text-xs text-[var(--color-danger)]">
          {`An Agent can have at most ${SUBAGENT_LIMITS.roles} roles.`}
        </p>
      )}
      {check.descriptions.overBudget && (
        <p role="alert" className="text-xs text-[var(--color-danger)]">
          {`All role descriptions together are limited to ${limit} characters (${used} used).`}
        </p>
      )}
      {!check.valid && !check.roles.overLimit && !check.descriptions.overBudget && (
        <p role="alert" className="text-xs text-[var(--color-danger)]">
          Some roles are invalid. Fix them before saving.
        </p>
      )}

      {state.drafts.length === 0 ? (
        <div className="rounded-xl border border-dashed border-[var(--color-border)] p-8 text-center text-sm text-neutral-500">
          No roles configured. Add a role so the main session can delegate to it with the Agent tool.
        </div>
      ) : (
        <div className="space-y-3">
          {state.drafts.map((draft, index) => (
            <article
              key={`${draft.name}-${index}`}
              aria-label={draft.name}
              className="space-y-3 rounded-xl border border-[var(--color-border)] bg-white p-4"
            >
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <p className="truncate font-mono text-sm font-semibold text-[var(--color-fg)]" title={draft.name}>{draft.name}</p>
                  <p className="mt-1 line-clamp-2 text-xs text-[var(--color-fg-muted)]">{draft.description || "No description"}</p>
                </div>
                <div className="flex shrink-0 gap-1">
                  <Button variant="ghost" size="icon" aria-label={`Edit ${draft.name}`} title={`Edit ${draft.name}`} disabled={update.isPending} onClick={() => edit(index, draft)}>
                    <Pencil className="h-3.5 w-3.5" />
                  </Button>
                  <Button variant="ghost" size="icon" className="text-[var(--color-danger)]" aria-label={`Delete ${draft.name}`} title={`Delete ${draft.name}`} disabled={update.isPending} onClick={() => setRemoving(index)}>
                    <Trash2 className="h-3.5 w-3.5" />
                  </Button>
                </div>
              </div>
              <dl className="grid grid-cols-1 gap-2 text-xs sm:grid-cols-3">
                <div className="min-w-0">
                  <dt className="text-[var(--color-fg-subtle)]">Model</dt>
                  <dd className="mt-0.5 truncate text-[var(--color-fg)]" title={subagentModelLabel(draft)}>{subagentModelLabel(draft)}</dd>
                </div>
                <div>
                  <dt className="text-[var(--color-fg-subtle)]">Thinking</dt>
                  <dd className="mt-0.5 text-[var(--color-fg)]">{draft.thinking ? thinkingLevelLabel(draft.thinking) : "Not overridden"}</dd>
                </div>
                <div>
                  <dt className="text-[var(--color-fg-subtle)]">Role instructions</dt>
                  <dd className="mt-0.5 text-[var(--color-fg)]">{draft.system.trim() ? "Configured" : "None"}</dd>
                </div>
              </dl>
            </article>
          ))}
        </div>
      )}

      {editing && (
        <SubagentFormDialog
          open
          onOpenChange={(open) => {
            if (!open) {
              setEditing(undefined);
              setDialogError(undefined);
            }
          }}
          draft={editing.draft}
          others={state.drafts.filter((_, index) => index !== editing.index)}
          parentModel={agent.model}
          saving={update.isPending}
          error={dialogError?.message}
          conflict={dialogError?.conflict}
          onReload={reload}
          onSave={saveRole}
        />
      )}

      <ConfirmDialog
        open={removing !== undefined}
        onOpenChange={(open) => { if (!open) setRemoving(undefined); }}
        title="Delete role"
        description={`Remove the "${removing !== undefined ? state.drafts[removing]?.name ?? "" : ""}" role? The main session will no longer be able to delegate to it; existing Child Sessions keep their frozen role configuration.`}
        confirmLabel="Delete"
        onConfirm={() => { if (removing !== undefined) remove(removing); }}
      />

      <ConfirmDialog
        open={clearing}
        onOpenChange={setClearing}
        title="Clear all roles"
        description="Remove every role from this Agent? The main session loses its named roles; existing Child Sessions keep their frozen role configuration."
        confirmLabel="Clear all"
        onConfirm={clearAll}
      />
    </div>
  );
}
