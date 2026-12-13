import "@testing-library/jest-dom";
import "./utils/window.mock";
import { cleanup } from "@testing-library/react";
import { render, screen } from "./utils";
import { describe, beforeEach, afterEach, expect, test, vi } from "vitest";
import { act } from "react";
import App from "@/App";

vi.mock("@/layouts/DashboardLayout", () => ({ DashboardLayout: () => <main>Workspace</main> }));

describe("Catalyst app shell", () => {
  beforeEach(async () => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    await act(async () => {
      render(<App />);
    });
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  test("renders the Catalyst splash screen", () => {
    expect(screen.getByAltText("Catalyst")).toBeInTheDocument();
    expect(screen.getByText(/Preparing your workspace and syncing server state/i)).toBeInTheDocument();
    expect(window.context.setAlwaysOnTop).not.toHaveBeenCalled();
    expect(window.context.appReady).toHaveBeenCalled();
  });

  test("shows the loading spinner after the splash delay", async () => {
    expect(screen.queryByRole("status", { name: /loading/i })).not.toBeInTheDocument();

    await act(async () => {
      vi.advanceTimersByTime(800);
    });

    expect(screen.getByRole("status", { name: /loading/i })).toBeInTheDocument();
  });

  test("opens immediately when ready without a delayed resize", async () => {
    cleanup();
    vi.mocked(window.context.appReady).mockResolvedValueOnce({ ready: true });
    await act(async () => { render(<App />); });
    expect(screen.getByText("Workspace")).toBeInTheDocument();
    await act(async () => { vi.advanceTimersByTime(3000); });
    expect(window.context.resizeWindow).not.toHaveBeenCalled();
  });

  test("falls back when readiness never resolves", async () => {
    await act(async () => { vi.advanceTimersByTime(2500); });
    expect(screen.getByText("Workspace")).toBeInTheDocument();
  });

  test("ignores a readiness response arriving after unmount", async () => {
    cleanup();
    let ready!: (value: { ready: boolean }) => void;
    vi.mocked(window.context.appReady).mockImplementationOnce(() => new Promise(resolve => { ready = resolve; }));
    const mounted = render(<App />);
    mounted.unmount();
    await act(async () => {
      ready({ ready: true });
      await Promise.resolve();
      vi.advanceTimersByTime(3000);
    });
    expect(window.context.setAlwaysOnTop).not.toHaveBeenCalledWith(false);
    expect(window.context.resizeWindow).not.toHaveBeenCalled();
  });

});
