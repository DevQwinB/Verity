"use client";

import { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import { WatchWalletChanges } from "@stellar/freighter-api";
import {
  connectWallet,
  evaluateWalletChange,
  signXdr,
  WalletError,
  type WalletErrorCode,
} from "../lib/wallet";
import {
  fetchChallenge,
  exchangeChallenge,
  getConfig,
  getSession,
  logout as apiLogout,
  SESSION_EXPIRED_EVENT,
} from "../lib/client-api";
import { NETWORK_PASSPHRASE } from "../lib/config";
import type { SessionClaims } from "../lib/session-claims";

export interface WalletProblem {
  message: string;
  /** Set when the wallet itself is the problem, so the UI can offer the fix. */
  code: WalletErrorCode | null;
}

interface WalletState {
  account: string | null;
  /** True until /api/session has answered: nobody is known to be signed out
   * yet, so account controls must not offer "Connect wallet". */
  restoring: boolean;
  connecting: boolean;
  networkOk: boolean;
  networkPassphrase: string;
  problem: WalletProblem | null;
  login: () => Promise<void>;
  logout: () => Promise<void>;
  dismissProblem: () => void;
  reportWrongNetwork: (message: string) => void;
}

const SESSION_EXPIRED_PROBLEM: WalletProblem = {
  message: "Your session has expired. Connect your wallet again to continue.",
  code: null,
};

/** setTimeout fires at once for anything longer than this. */
const MAX_TIMER_MS = 2_147_483_647;

const WalletContext = createContext<WalletState | null>(null);

export function WalletProvider({ children }: { children: React.ReactNode }) {
  const [account, setAccount] = useState<string | null>(null);
  // Starts true on the server as well, so the first client render matches it.
  const [restoring, setRestoring] = useState(true);
  // When the current session ends, on this machine's clock; null if it carries
  // no expiry.
  const [expiresAt, setExpiresAt] = useState<number | null>(null);
  const [connecting, setConnecting] = useState(false);
  const [networkOk, setNetworkOk] = useState(true);
  const [networkPassphrase, setNetworkPassphrase] = useState(NETWORK_PASSPHRASE);
  const [problem, setProblem] = useState<WalletProblem | null>(null);

  // Counts changes of session. A check that was already in flight when the
  // session changed (signed out, say) is stale and must not undo the change.
  const generation = useRef(0);
  const accountRef = useRef<string | null>(null);

  const startSession = useCallback((nextAccount: string, expiresInMs: number | null) => {
    generation.current += 1;
    accountRef.current = nextAccount;
    setAccount(nextAccount);
    setExpiresAt(expiresInMs === null ? null : Date.now() + expiresInMs);
    setRestoring(false);
    setProblem((current) => (current === SESSION_EXPIRED_PROBLEM ? null : current));
  }, []);

  /** Drops the session here. Pass a problem to explain why. */
  const endSession = useCallback((nextProblem: WalletProblem | null) => {
    generation.current += 1;
    accountRef.current = null;
    setAccount(null);
    setExpiresAt(null);
    setRestoring(false);
    setNetworkOk(true);
    if (nextProblem) setProblem(nextProblem);
  }, []);

  /** Asks the server who is signed in, and applies the answer unless the
   * session has changed here in the meantime. */
  const checkSession = useCallback(() => {
    const asked = generation.current;
    getSession()
      // A failed check says nothing about a session already known.
      .catch((): SessionClaims | null => null)
      .then((session) => {
        if (asked !== generation.current) return;
        if (session?.account) {
          startSession(session.account, session.expires_in_ms);
        } else if (accountRef.current === null) {
          setRestoring(false);
        } else if (session) {
          endSession(SESSION_EXPIRED_PROBLEM);
        }
      });
  }, [startSession, endSession]);

  useEffect(() => {
    checkSession();
    getConfig()
      .then((cfg) => {
        if (cfg.network_passphrase) setNetworkPassphrase(cfg.network_passphrase);
      })
      .catch(() => {});
  }, [checkSession]);

  // The session lives an hour. When the server stops recognising it, show
  // that here rather than leaving a connected-looking account that cannot act.
  useEffect(() => {
    const onExpired = () => endSession(SESSION_EXPIRED_PROBLEM);
    window.addEventListener(SESSION_EXPIRED_EVENT, onExpired);
    return () => window.removeEventListener(SESSION_EXPIRED_EVENT, onExpired);
  }, [endSession]);

  // Sign out when the session's time is up, not on the next action that fails.
  useEffect(() => {
    if (!account || expiresAt === null) return;
    const delay = Math.min(Math.max(0, expiresAt - Date.now()), MAX_TIMER_MS);
    const id = setTimeout(() => window.dispatchEvent(new Event(SESSION_EXPIRED_EVENT)), delay);
    return () => clearTimeout(id);
  }, [account, expiresAt]);

  // Timers drift in background tabs, and the session may have changed in
  // another tab, so ask again when this one comes back to the foreground.
  useEffect(() => {
    if (restoring) return;
    const onVisibilityChange = () => {
      if (document.visibilityState === "visible") checkSession();
    };
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => document.removeEventListener("visibilitychange", onVisibilityChange);
  }, [restoring, checkSession]);

  // The session is for one account on one network. If Freighter switches
  // accounts, sign out; if it switches networks, keep the session and block
  // signing until it returns to the deployment's network.
  useEffect(() => {
    if (!account) return;
    const watcher = new WatchWalletChanges(3000);
    watcher.watch(({ address, network, networkPassphrase: walletPassphrase }) => {
      const effect = evaluateWalletChange(
        { address, network, networkPassphrase: walletPassphrase },
        account,
        networkPassphrase
      );
      if (effect.kind === "account-switched") {
        // The wallet is a different account now, so the UI must disconnect
        // either way; if deleting the cookie fails, the old session cookie
        // may simply remain until it expires. The "Freighter switched..."
        // message below stays the one the user sees.
        apiLogout().catch(() => {});
        endSession({
          message: "Freighter switched to a different account. Connect again to continue as that account.",
          code: null,
        });
        return;
      }
      if (effect.kind === "wrong-network") {
        setNetworkOk(false);
        setProblem({ message: effect.message, code: "wrong-network" });
        return;
      }
      if (effect.kind === "network-ok") {
        setNetworkOk(true);
        setProblem((current) => (current?.code === "wrong-network" ? null : current));
      }
    });
    return () => watcher.stop();
  }, [account, networkPassphrase, endSession]);

  const login = useCallback(async () => {
    setConnecting(true);
    setProblem(null);
    try {
      const address = await connectWallet(networkPassphrase);
      const { transaction, network_passphrase } = await fetchChallenge(address);
      const signed = await signXdr(transaction, {
        networkPassphrase: network_passphrase || networkPassphrase,
        address,
      });
      const { account: authedAccount } = await exchangeChallenge(signed);
      // /api/auth answers with the account only; the expiry comes from the
      // session route.
      const session = await getSession().catch(() => null);
      setNetworkOk(true);
      startSession(authedAccount, session?.expires_in_ms ?? null);
    } catch (err) {
      setProblem({
        message: err instanceof Error ? err.message : "Wallet connection failed.",
        code: err instanceof WalletError ? err.code : null,
      });
    } finally {
      setConnecting(false);
    }
  }, [networkPassphrase, startSession]);

  const logout = useCallback(async () => {
    setProblem(null);
    try {
      await apiLogout();
    } catch {
      // The cookie is httpOnly, so the client cannot clear it itself: showing
      // the user as disconnected while it survives would sign them back in on
      // the next reload. Keep the session shown and say what happened.
      setProblem({
        message: "Could not sign you out. Check your connection and try again.",
        code: null,
      });
      return;
    }
    endSession(null);
  }, [endSession]);

  const dismissProblem = useCallback(() => {
    setProblem((current) => (current?.code === "wrong-network" && !networkOk ? current : null));
  }, [networkOk]);

  const reportWrongNetwork = useCallback((message: string) => {
    setNetworkOk(false);
    setProblem({ message, code: "wrong-network" });
  }, []);

  return (
    <WalletContext.Provider
      value={{
        account,
        restoring,
        connecting,
        networkOk,
        networkPassphrase,
        problem,
        login,
        logout,
        dismissProblem,
        reportWrongNetwork,
      }}
    >
      {children}
    </WalletContext.Provider>
  );
}

export function useWallet(): WalletState {
  const ctx = useContext(WalletContext);
  if (!ctx) throw new Error("useWallet must be used within WalletProvider");
  return ctx;
}
