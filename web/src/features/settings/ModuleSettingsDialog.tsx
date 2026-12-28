import * as RadixDialog from "@radix-ui/react-dialog";
import { Suspense, useCallback, useContext, useMemo, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { Settings2, X } from "lucide-react";
import { Button } from "../../components/ui/Button";
import { adminSettingsRegistry, settingsRegistry } from "../../modules/registry";
import type { WorkbenchModule } from "../../shared/schema";
import { ExternalSettingsFrame } from "../../components/ExternalFrame";
import { ThemeContext } from "../../shared/theme";
import { Notice } from "../../components/ui/Notice";
import { Skeleton } from "../../components/ui/States";
import { EmptyState } from "../../components/ui/EmptyState";
import { ConfirmDialog } from "../../components/ui/ConfirmDialog";
import { SettingsDialogContext, type SettingsDialogControl } from "../../shared/settingsDialog";
import { useIsAdmin } from "../../shared/auth";
import { cn } from "../../shared/cn";

export function ModuleSettingsDialog({ module, scope = "personal" }: {
  module: WorkbenchModule; scope?: "personal" | "admin";
}) {
  const isAdmin = useIsAdmin();
  const Settings = (scope === "admin" ? adminSettingsRegistry : settingsRegistry)[module.id];
  const theme = useContext(ThemeContext);
  const [params, setParams] = useSearchParams();
  const open = params.get("module") === module.id && (params.get("tab") ?? "modules") === "modules";
  const setOpen = useCallback((next: boolean) => {
    setParams((current) => {
      const value = new URLSearchParams(current);
      if (next) {
        value.set("tab", "modules");
        value.set("module", module.id);
      } else if (value.get("module") === module.id) {
        value.delete("module");
      }
      return value;
    }, { replace: true });
  }, [module.id, setParams]);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const discard = useRef(false);
  const dirty = useRef(false);
  const control = useMemo<SettingsDialogControl>(
    () => ({
      setDirty: (next) => {
        dirty.current = next;
      },
      requestClose: () => {
        if (dirty.current) setConfirmDiscard(true);
        else setOpen(false);
      },
    }),
    [setOpen],
  );
  if (scope === "admin" && !isAdmin) return null;
  if (module.kind === "external" ? scope !== "admin" || !module.settingsEntry : !Settings) return null;
  return (
    <RadixDialog.Root open={open} onOpenChange={(next) => (next ? setOpen(true) : control.requestClose())}>
      <RadixDialog.Trigger asChild>
        <Button variant="secondary" size="sm" aria-label={`${module.name}设置`}>
          <Settings2 size={14} aria-hidden="true" />
          设置
        </Button>
      </RadixDialog.Trigger>
      <RadixDialog.Portal>
        <RadixDialog.Overlay className="ui-overlay" />
        <RadixDialog.Content
          className={cn("ui-dialog", module.kind === "external" ? "ui-dialog-lg" : "ui-dialog-md")}
          aria-describedby={undefined}
        >
          <div className="ui-dialog-header">
            <RadixDialog.Title className="ui-dialog-title">{module.name}设置</RadixDialog.Title>
            <div className="ui-dialog-header-actions">
              <RadixDialog.Close asChild>
                <Button variant="ghost" size="icon" aria-label="关闭业务设置">
                  <X size={16} />
                </Button>
              </RadixDialog.Close>
            </div>
          </div>
          <div className="ui-dialog-body">
            {!module.enabled && module.kind === "external" && (
              <Notice title="业务已停用" className="mb-4" />
            )}
            {module.kind === "external" && module.pending && (
              <Notice title={module.enabled ? "正在启用" : "正在停用"} className="mb-4" />
            )}
            {module.kind === "external" && module.health === "offline" && (
              <Notice tone="warning" title="服务不可达" className="mb-4" />
            )}
            {module.kind === "external" && module.health === "incompatible" && (
              <Notice tone="danger" title="协议不兼容" className="mb-4" />
            )}
            <SettingsDialogContext.Provider value={control}>
              <Suspense fallback={<Skeleton className="h-48" />}>
                {module.kind === "external" && module.settingsEntry ? (
                  <ExternalSettingsFrame moduleId={module.id} entry={module.settingsEntry} theme={theme} />
                ) : Settings ? (
                  <Settings enabled={module.enabled} />
                ) : (
                  <EmptyState title="暂无配置项" />
                )}
              </Suspense>
            </SettingsDialogContext.Provider>
          </div>
          <ConfirmDialog
            open={confirmDiscard}
            title="放弃未保存的修改？"
            busy={false}
            confirmLabel="放弃修改"
            cancelLabel="继续编辑"
            onCancel={() => setConfirmDiscard(false)}
            onConfirm={() => {
              discard.current = true;
              setConfirmDiscard(false);
            }}
            onClosed={() => {
              if (!discard.current) return;
              discard.current = false;
              dirty.current = false;
              setOpen(false);
            }}
          />
        </RadixDialog.Content>
      </RadixDialog.Portal>
    </RadixDialog.Root>
  );
}
