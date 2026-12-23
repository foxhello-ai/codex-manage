import { useEffect, useMemo, useState } from "react";
import type { ModelCatalogResponse, ModelOption, SessionModelState, UpdateModelSelectionInput } from "../shared/models";
import { defaultEffortForModel, filterAndSortModels } from "./modelSelection";
import { BottomSheet } from "./BottomSheet";

type MobileModelMenu = "model" | "effort" | null;

export function ModelSelector({
  open,
  catalog,
  current,
  loading,
  submitting,
  error,
  onClose,
  onApply
}: {
  open: boolean;
  catalog: ModelCatalogResponse | null;
  current: SessionModelState;
  loading: boolean;
  submitting: boolean;
  error: string | null;
  onClose: () => void;
  onApply: (input: UpdateModelSelectionInput) => Promise<void>;
}) {
  const [selectedModel, setSelectedModel] = useState<string | null>(null);
  const [selectedProvider, setSelectedProvider] = useState<string | null>(null);
  const [reasoningEffort, setReasoningEffort] = useState<string | null>(null);
  const [effortNotice, setEffortNotice] = useState<string | null>(null);
  const [mobileMenu, setMobileMenu] = useState<MobileModelMenu>(null);
  const models = useMemo(() => filterAndSortModels(catalog?.models ?? [], ""), [catalog]);
  const selected = catalog?.models.find((model) => model.model === selectedModel && (model.providerId ?? null) === selectedProvider) ?? null;

  useEffect(() => {
    if (!open) return;
    const preferred = current.mode === "override" ? current.preferredModel : null;
    const preferredProvider = current.mode === "override" ? current.preferredModelProvider : null;
    const initial = catalog?.models.find((model) => model.model === preferred && (model.providerId ?? null) === preferredProvider)
      ?? catalog?.models.find((model) => model.model === preferred)
      ?? catalog?.models.find((model) => model.isDefault)
      ?? catalog?.models[0]
      ?? null;
    const previousEffort = current.preferredReasoningEffort ?? current.actualReasoningEffort;
    setSelectedModel(initial?.model ?? null);
    setSelectedProvider(initial?.providerId ?? null);
    setReasoningEffort(initial ? defaultEffortForModel(initial, previousEffort) : null);
    setEffortNotice(initial && previousEffort && !initial.supportedReasoningEfforts.includes(previousEffort)
      ? `原推理强度 ${previousEffort} 不受支持，已选择 ${initial.defaultReasoningEffort ?? "模型默认值"}。`
      : null);
    setMobileMenu(null);
  }, [open, catalog, current.mode, current.preferredModel, current.preferredModelProvider, current.preferredReasoningEffort, current.actualReasoningEffort]);

  if (!open) return null;

  function applyMobileModel(model: ModelOption) {
    const nextEffort = defaultEffortForModel(model, reasoningEffort ?? current.actualReasoningEffort);
    setSelectedModel(model.model);
    setSelectedProvider(model.providerId ?? null);
    setReasoningEffort(nextEffort);
    setMobileMenu(null);
    void onApply({ mode: "override", model: model.model, modelProvider: model.providerId ?? null, reasoningEffort: nextEffort });
  }

  function applyMobileEffort(nextEffort: string | null) {
    setReasoningEffort(nextEffort);
    setEffortNotice(null);
    setMobileMenu(null);
    if (selectedModel) void onApply({ mode: "override", model: selectedModel, modelProvider: selectedProvider, reasoningEffort: nextEffort });
  }

  return (
    <BottomSheet title="会话模型" description="选择模型或推理强度后立即应用到当前会话。" onClose={onClose} busy={submitting} className="modelSheet" actions={<button className="ghostButton" type="button" disabled={submitting} onClick={() => void onApply({ mode: "follow_session" })}>重置为默认设置</button>}>
        <div className="modelSelectorMobile">

          {error ? <div className="modelSelectorMobileMessage errorBanner">{error}</div> : null}
          {effortNotice ? <div className="modelSelectorMobileMessage modelEffortNotice" role="status">{effortNotice}</div> : null}

          <div className="mobileModelMenuRows">
            <button
              className={`mobileModelMenuRow${mobileMenu === "model" ? " active" : ""}`}
              type="button"
              onClick={() => setMobileMenu((currentMenu) => currentMenu === "model" ? null : "model")}
              disabled={submitting}
            >
              <span>模型</span>
              <strong>{selected?.displayName ?? selectedModel ?? "未选择"}</strong>
              <span aria-hidden="true">›</span>
            </button>
            <button
              className={`mobileModelMenuRow${mobileMenu === "effort" ? " active" : ""}`}
              type="button"
              onClick={() => setMobileMenu((currentMenu) => currentMenu === "effort" ? null : "effort")}
              disabled={!selected || submitting}
            >
              <span>推理强度</span>
              <strong>{reasoningEffort ?? "默认"}</strong>
              <span aria-hidden="true">›</span>
            </button>

          </div>

          {mobileMenu === "model" ? (
            <div className="mobileModelSubmenu" role="listbox" aria-label="支持模型">
              {loading && !catalog ? <div className="emptyState">正在读取支持模型...</div> : null}
              {!loading && models.length === 0 ? <div className="emptyState">没有可用模型</div> : null}
              {models.map((model) => (
                <button
                  type="button"
                  role="option"
                  aria-selected={selectedModel === model.model}
                  className={`mobileModelOption${selectedModel === model.model ? " selected" : ""}`}
                  key={model.model}
                  onClick={() => applyMobileModel(model)}
                  disabled={submitting}
                >
                  <span>
                    <strong>{model.displayName}</strong>
                    <small>{model.providerName ? `${model.providerName} · ` : ""}{model.model}</small>
                  </span>
                  {model.model === current.actualModel ? <b>当前</b> : model.isDefault ? <b>默认</b> : null}
                </button>
              ))}
            </div>
          ) : null}

          {mobileMenu === "effort" ? (
            <div className="mobileModelSubmenu" role="listbox" aria-label="推理强度选项">
              <button className="mobileModelOption" role="option" aria-selected={!reasoningEffort} type="button" onClick={() => applyMobileEffort(null)} disabled={submitting}>
                <strong>默认</strong>
                {!reasoningEffort ? <b>✓</b> : null}
              </button>
              {selected?.supportedReasoningEfforts.map((effort) => (
                <button className="mobileModelOption" role="option" aria-selected={reasoningEffort === effort} type="button" key={effort} onClick={() => applyMobileEffort(effort)} disabled={submitting}>
                  <strong>{effort}</strong>
                  {reasoningEffort === effort ? <b>✓</b> : null}
                </button>
              ))}
            </div>
          ) : null}
        </div>
    </BottomSheet>
  );
}
