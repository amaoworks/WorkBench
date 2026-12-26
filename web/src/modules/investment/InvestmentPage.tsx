import { useContext, useEffect, useRef, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Navigate, useSearchParams } from "react-router-dom";
import { Button, ButtonLink } from "../../components/ui/Button";
import { Notice } from "../../components/ui/Notice";
import { Skeleton } from "../../components/ui/States";
import { ThemeContext, type Theme } from "../../shared/theme";
import { refreshSchwabToken, useMarketDataStatus, useRefreshInvestment, useSchwabSettings } from "./queries";
import { SCHWAB_LOGIN_PATH } from "./schwabLogin";
import { useIsAdmin } from "../../shared/auth";
import { moduleQueryKey } from "../../shared/queryKeys";
import { chartSymbolCode } from "./schema";

export default function InvestmentPage() {
  const [searchParams] = useSearchParams();
  // Price monitoring moved to its own subpage; keep old links and notification routes working.
  if (searchParams.get("tab") === "monitor") {
    const next = new URLSearchParams(searchParams);
    next.delete("tab");
    next.delete("view");
    const query = next.toString();
    return <Navigate to={`/investment/monitor${query ? `?${query}` : ""}`} replace />;
  }
  return <InvestmentChart />;
}

function InvestmentChart() {
  const isAdmin = useIsAdmin();
  const market = useMarketDataStatus();
  const provider = market.data?.provider;
  const connected = market.data?.schwabConnected === true;
  const reauthorizationRequired = market.data?.reauthorizationRequired === true;
  const schwab = useSchwabSettings(provider === "none" || connected);
  const refresh = useRefreshInvestment();
  const retry = useMutation({
    mutationFn: refreshSchwabToken,
    onSettled: refresh,
  });
  const [searchParams] = useSearchParams();
  const symbol = chartSymbolCode(searchParams.get("symbol") ?? "") || undefined;
  const theme = useContext(ThemeContext);

  const login = schwab.data?.configured && (
    <Button
      onClick={() => {
        window.location.href = SCHWAB_LOGIN_PATH;
      }}
    >
      登录 Schwab
    </Button>
  );
  const banner = connected && schwab.data?.lastError ? (
    <Notice
      tone="danger"
      title="Schwab 连接异常"
      action={
        <Button variant="secondary" disabled={retry.isPending} onClick={() => retry.mutate()}>
          {retry.isPending ? "重试中…" : "重试连接"}
        </Button>
      }
    >
      {schwab.data.lastError}
    </Notice>
  ) : null;

  return (
    <div data-full-bleed="">
      <h1 className="sr-only">投资</h1>
      <section className="investment-view" aria-label="投资终端">
        {market.isPending && <Skeleton className="investment-terminal" />}
        {market.isError && (
          <div className="investment-gate">
            <Notice
              tone="danger"
              title="行情配置加载失败"
              action={
                <Button variant="secondary" onClick={() => market.refetch()}>
                  重新加载
                </Button>
              }
            >
              {market.error.message}
            </Notice>
          </div>
        )}
        {provider === "none" && reauthorizationRequired && (
          <div className="investment-gate">
            <Notice
              tone="warning"
              title="Schwab 授权已失效"
              action={
                <Button
                  onClick={() => {
                    window.location.href = SCHWAB_LOGIN_PATH;
                  }}
                >
                  重新授权
                </Button>
              }
            >
              行情和交易已暂停。
            </Notice>
          </div>
        )}
        {provider === "none" && !reauthorizationRequired && (
          <div className="investment-gate">
            <Notice
              title="暂无可用行情源"
              action={
                <>
                  <ButtonLink variant="secondary" to={isAdmin
                    ? "/admin/settings?tab=modules&module=investment" : "/settings?tab=modules&module=investment"}>
                    {isAdmin ? "后台设置" : "券商连接"}
                  </ButtonLink>
                  {login}
                </>
              }
            >
              {isAdmin ? "启用富途行情，或绑定本人 Schwab。" : "绑定本人 Schwab，或联系管理员启用富途行情。"}
            </Notice>
          </div>
        )}
        {(provider === "schwab" || provider === "futu") && <InvestmentTerminal key={JSON.stringify([provider, symbol])}
          theme={theme} symbol={symbol} />}
        {provider === "futu" && reauthorizationRequired && (
          <div className="investment-banner">
            <Notice tone="warning" title="Schwab 授权已失效" action={
              <Button variant="secondary" onClick={() => { window.location.href = SCHWAB_LOGIN_PATH; }}>重新授权</Button>
            }>
              已切换富途看盘，账户与交易已暂停。
            </Notice>
          </div>
        )}
        {banner && <div className="investment-banner">{banner}</div>}
      </section>
    </div>
  );
}

/** Parent-side limits: they hold even when the terminal document never runs its own loading script. */
const TERMINAL_SLOW_MS = 20_000;
const TERMINAL_STALL_MS = 90_000;
type TerminalLoad = "loading" | "slow" | "stalled" | "ready" | "failed";

function InvestmentTerminal({ theme, symbol }: { theme: Theme; symbol?: string }) {
  const frame = useRef<HTMLIFrameElement>(null);
  const client = useQueryClient();
  const themeRef = useRef(theme);
  // Keep the chart document and its selected symbol/interval across theme changes.
  const [src] = useState(() => {
    const params = new URLSearchParams({ theme });
    if (symbol) params.set("symbol", symbol);
    return "/investment/terminal?" + params;
  });
  const [attempt, setAttempt] = useState(0);
  const [load, setLoad] = useState<TerminalLoad>("loading");
  const heardFromTerminal = useRef(false);
  const lastProgress = useRef(0);
  useEffect(() => {
    themeRef.current = theme;
    frame.current?.contentWindow?.postMessage({ type: "workbench.theme", theme }, window.location.origin);
  }, [theme]);
  useEffect(() => {
    // Restart the watchdog for every mounted frame, including a retry.
    heardFromTerminal.current = false;
    lastProgress.current = Date.now();
    const timer = window.setInterval(() => {
      setLoad((current) => {
        if (current === "ready" || current === "failed" || current === "stalled") return current;
        const idle = Date.now() - lastProgress.current;
        if (idle >= TERMINAL_STALL_MS) return "stalled";
        // The terminal shows its own "still loading" state; only cover for a silent frame.
        if (!heardFromTerminal.current && idle >= TERMINAL_SLOW_MS) return "slow";
        return current;
      });
    }, 1000);
    return () => window.clearInterval(timer);
  }, [attempt]);
  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      if (event.origin !== window.location.origin || event.source !== frame.current?.contentWindow) return;
      const type: unknown = event.data?.type;
      if (type === "workbench.terminal.toggle-ai") {
        window.dispatchEvent(new Event("workbench:toggle-ai"));
        return;
      }
      if (type === "workbench.terminal.progress" || type === "workbench.terminal.slow") {
        heardFromTerminal.current = true;
        if (type === "workbench.terminal.progress") lastProgress.current = Date.now();
        setLoad((current) => (current === "slow" ? "loading" : current));
        return;
      }
      if (type === "workbench.terminal.ready") {
        setLoad("ready");
        return;
      }
      if (type === "workbench.terminal.failed") {
        heardFromTerminal.current = true;
        setLoad("failed");
        return;
      }
      if (type !== "workbench.schwab.status_changed" && type !== "workbench.market-data.status_changed") return;
      void client.invalidateQueries({ queryKey: moduleQueryKey("investment", "market-data") });
      void client.invalidateQueries({
        queryKey: moduleQueryKey("investment", "schwab"),
      });
      void client.invalidateQueries({
        queryKey: moduleQueryKey("investment", "widget"),
      });
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [client]);
  return (
    <div className="investment-terminal-shell">
      <iframe
        key={attempt}
        ref={frame}
        title="投资终端"
        className="investment-terminal"
        allowFullScreen
        src={src}
        onLoad={() => {
          frame.current?.contentWindow?.postMessage({ type: "workbench.theme", theme: themeRef.current }, window.location.origin);
        }}
      />
      {(load === "slow" || load === "stalled") && (
        <div className="investment-terminal-cover" role={load === "stalled" ? "alert" : "status"}>
          <strong>{load === "stalled" ? "图表加载失败" : "还在加载图表…"}</strong>
          {load === "stalled" && <p>超过 90 秒没有进展</p>}
          <Button variant={load === "stalled" ? "primary" : "secondary"} size="sm" onClick={() => {
            setLoad("loading");
            setAttempt((value) => value + 1);
          }}>
            重新加载
          </Button>
        </div>
      )}
    </div>
  );
}
