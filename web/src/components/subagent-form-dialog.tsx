import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogHeader, DialogFooter } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { AgentThinkingPicker, type ThinkingUnsetCopy } from "@/components/agent-thinking-picker";
import { PI_MODELS } from "@/lib/agent-runtime";
import { useModelProviders } from "@/lib/hooks/use-model-providers";
import { useModelThinkingOptions, type ThinkingLevel } from "@/lib/hooks/use-thinking-options";
import {
  SUBAGENT_LIMITS,
  validateSubagentDraft,
  type SubagentDraft,
  type SubagentFieldErrors,
} from "@/lib/agent-subagents";

/** The option that leaves the model to the calling parent Turn. */
export const INHERIT_PARENT_MODEL = "";

/** An unset role level is no override: the caller's request, then the Agent/model default rules apply. */
const ROLE_THINKING_UNSET: ThinkingUnsetCopy = {
  label: "Not configured (caller / default rules)",
  reset: "Not configured",
  hint: "A set level always applies to this role and replaces the caller’s request. Not configured keeps the caller’s request, then the Agent’s preference or the model default.",
};

interface SubagentFormDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The role being edited; a blank role when adding. */
  draft: SubagentDraft;
  /** The Agent's other roles, for name uniqueness and the description budget. */
  others: SubagentDraft[];
  /** The main Agent's model, used as the thinking reference when inheriting. */
  parentModel: string;
  /** Return `false` to keep the dialog open when persisting fails. */
  onSave: (draft: SubagentDraft) => void | boolean | Promise<void | boolean>;
  saving?: boolean;
  error?: string;
  conflict?: boolean;
  onReload?: () => void;
}

/**
 * Add or edit one subagent role. The role's optional model, thinking and
 * instructions live here rather than in AgentFormDialog: long instruction text
 * and async capability lookups would crowd the Agent's basic information form.
 */
export function SubagentFormDialog({
  open,
  onOpenChange,
  draft,
  others,
  parentModel,
  onSave,
  saving = false,
  error,
  conflict = false,
  onReload,
}: SubagentFormDialogProps) {
  const [form, setForm] = useState<SubagentDraft>(draft);
  const [errors, setErrors] = useState<SubagentFieldErrors>({});
  const [notice, setNotice] = useState<string>();
  const [lastInput, setLastInput] = useState({ open, draft });
  if (lastInput.open !== open || lastInput.draft !== draft) {
    setLastInput({ open, draft });
    if (open) {
      setForm(draft);
      setErrors({});
      setNotice(undefined);
    }
  }

  const providers = useModelProviders(open);
  const modelChoices: { value: string; label: string }[] = [
    { value: INHERIT_PARENT_MODEL, label: "Inherit parent Turn model (default)" },
    ...PI_MODELS,
    ...(providers.data ?? []).flatMap((provider) =>
      provider.models.map((model) => ({ value: `${provider.id}/${model.id}`, label: `${model.name} · ${provider.name}` }))),
  ];
  const inherits = !form.model.trim();
  // Inheriting means the role runs on whatever the main Agent runs; its
  // capabilities are the only honest preview of the levels available.
  const referenceModel = inherits ? parentModel : form.model.trim();
  const thinking = useModelThinkingOptions(referenceModel, open);
  const thinkingOptions = thinking.isError ? undefined : thinking.data;

  // A level the reference model does not offer can never take effect: reset it
  // instead of saving a role that the Host would refuse at delegation time.
  if (open && form.thinking && thinkingOptions && !thinkingOptions.choices.some((choice) => choice.value === form.thinking)) {
    setNotice(`Thinking level ${form.thinking} is not supported by ${referenceModel}; it was reset. Choose a supported level or leave it unconfigured.`);
    setForm({ ...form, thinking: undefined });
  }

  const usedDescriptions = others.reduce((total, other) => total + other.description.trim().length, 0) + form.description.trim().length;
  const remaining = SUBAGENT_LIMITS.descriptionTotal - usedDescriptions;

  function update(patch: Partial<SubagentDraft>) {
    setForm((current) => ({ ...current, ...patch }));
  }

  async function handleSubmit(event: React.FormEvent) {
    event.preventDefault();
    if (saving) return;
    const next = validateSubagentDraft(form, others);
    setErrors(next);
    if (Object.keys(next).length) return;
    const saved = await onSave(form);
    if (saved !== false) onOpenChange(false);
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(nextOpen) => { if (!saving) onOpenChange(nextOpen); }}
      ariaLabel={draft.name ? `Edit role ${draft.name}` : "Add role"}
      className="max-w-2xl"
    >
      <form onSubmit={(event) => { void handleSubmit(event); }}>
        <DialogHeader>
          <h2 className="text-lg font-semibold text-neutral-900">{draft.name ? `Edit role · ${draft.name}` : "Add role"}</h2>
          <p className="text-sm text-neutral-500">
            A named role this Agent can delegate to with the Agent tool. It belongs to this Agent only — no top-level Agent or shared library is created.
          </p>
        </DialogHeader>
        <div className="max-h-[65vh] space-y-4 overflow-y-auto pr-1">
          {error && (
            <div
              role="alert"
              className={conflict
                ? "rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800"
                : "rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-[var(--color-danger)]"}
            >
              <p>{error}</p>
              {conflict && onReload && (
                <button type="button" className="mt-1 underline" onClick={onReload}>
                  Reload latest configuration
                </button>
              )}
            </div>
          )}
          <div className="space-y-1.5">
            <label htmlFor="subagent-name" className="text-sm font-medium text-neutral-700">Role name</label>
            <Input
              id="subagent-name"
              placeholder="reviewer"
              value={form.name}
              onChange={(event) => update({ name: event.target.value })}
              aria-invalid={!!errors.name}
            />
            <p className="text-xs text-neutral-500">
              Lowercase letters, digits, _ and -, starting with a letter, max 64 characters. Unique within this Agent; “general-purpose” is reserved.
            </p>
            {errors.name && <p role="alert" className="text-xs text-[var(--color-danger)]">{errors.name}</p>}
          </div>

          <div className="space-y-1.5">
            <label htmlFor="subagent-description" className="text-sm font-medium text-neutral-700">Description</label>
            <Textarea
              id="subagent-description"
              placeholder="Reviews a draft plan and reports gaps"
              className="min-h-[70px]"
              value={form.description}
              onChange={(event) => update({ description: event.target.value })}
              aria-invalid={!!errors.description}
            />
            <p className="text-xs text-neutral-500">
              Shown to the main session so it can discover this role — it is not sent to the role itself.
              {" "}{form.description.trim().length}/{SUBAGENT_LIMITS.description} characters · {remaining} of {SUBAGENT_LIMITS.descriptionTotal.toLocaleString("en-US")} description characters remaining.
            </p>
            {errors.description && <p role="alert" className="text-xs text-[var(--color-danger)]">{errors.description}</p>}
          </div>

          <div className="space-y-1.5">
            <Select
              id="subagent-model"
              label="Model"
              value={form.model}
              onChange={(event) => update({ model: event.target.value })}
            >
              {modelChoices.map((choice) => (
                <option key={choice.value || "inherit"} value={choice.value}>{choice.label}</option>
              ))}
              {!inherits && !modelChoices.some((choice) => choice.value === form.model) && (
                <option value={form.model}>{`${form.model} (current)`}</option>
              )}
            </Select>
            <p className="text-xs text-neutral-500">
              Inheriting runs the role on the calling parent Turn model. Custom Model Provider models are listed after the built-in catalog.
              {providers.error ? " Custom models could not be loaded." : ""}
            </p>
            {errors.model && <p role="alert" className="text-xs text-[var(--color-danger)]">{errors.model}</p>}
          </div>

          <div className="space-y-2">
            <AgentThinkingPicker
              value={form.thinking}
              onChange={(value: ThinkingLevel | undefined) => update({ thinking: value })}
              options={thinkingOptions}
              loading={thinking.isFetching}
              error={thinking.error?.message}
              onRetry={() => void thinking.refetch()}
              unset={ROLE_THINKING_UNSET}
            />
            {inherits && (
              <p className="text-xs text-neutral-500">
                Thinking capabilities below use the main Agent’s current model as a reference ({parentModel}).
              </p>
            )}
            {inherits && form.thinking && (
              <p role="status" className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800">
                If the main Agent later switches to a model that does not support this thinking level, delegated runs will fail with an explicit error.
              </p>
            )}
            {notice && <p role="status" className="text-xs text-amber-800">{notice}</p>}
          </div>

          <div className="space-y-1.5">
            <label htmlFor="subagent-system" className="text-sm font-medium text-neutral-700">Role instructions</label>
            <Textarea
              id="subagent-system"
              placeholder="Instructions only this role receives. Leave empty for none."
              className="min-h-[120px] font-mono text-xs"
              value={form.system}
              onChange={(event) => update({ system: event.target.value })}
              aria-invalid={!!errors.system}
            />
            <p className="text-xs text-neutral-500">
              System instructions for this role alone. The role does not inherit the main Agent’s system prompt or Agent Files.
              {" "}{form.system.trim().length}/{SUBAGENT_LIMITS.system.toLocaleString("en-US")} characters. Leave empty for no role instructions.
            </p>
            {errors.system && <p role="alert" className="text-xs text-[var(--color-danger)]">{errors.system}</p>}
          </div>
        </div>
        <DialogFooter>
          <Button type="button" variant="outline" disabled={saving} onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button type="submit" disabled={saving}>{saving ? "Saving…" : "Save role"}</Button>
        </DialogFooter>
      </form>
    </Dialog>
  );
}
