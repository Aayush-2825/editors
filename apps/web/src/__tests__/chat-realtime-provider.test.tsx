import { act, render, screen } from "@testing-library/react";
import { EventEmitter } from "node:events";
import { beforeEach, describe, expect, it, vi } from "vitest";

class FakeSocket extends EventEmitter {
  connected = false;
  connect = vi.fn(() => {
    this.connected = true;
    queueMicrotask(() => this.emit("connect"));
    return this;
  });
  disconnect = vi.fn(() => this);
  timeout = vi.fn(() => ({ emit: vi.fn() }));
  emitToServer = vi.fn();
  // The component calls socket.emit for channel:leave; the fake keeps EventEmitter's emit for events.
}

const sockets: FakeSocket[] = [];
vi.mock("socket.io-client", () => ({
  io: () => {
    const socket = new FakeSocket();
    sockets.push(socket);
    return socket;
  },
}));
vi.mock("@/lib/realtime-url", () => ({ getRealtimeSocketOrigin: () => "http://localhost:4001" }));

import { ChatRealtimeProvider, useChatRealtime } from "@/components/chat/chat-realtime-provider";

function Probe() {
  const { connectionState, connectionError } = useChatRealtime();
  return (
    <div>
      <span data-testid="state">{connectionState}</span>
      <span data-testid="error">{connectionError ?? ""}</span>
    </div>
  );
}

const mount = async () => {
  render(
    <ChatRealtimeProvider enabled workspaceSlug="studio-a">
      <Probe />
    </ChatRealtimeProvider>,
  );
  // The provider publishes its client in a microtask; let that settle before events arrive.
  await act(async () => {});
};

describe("ChatRealtimeProvider eviction", () => {
  beforeEach(() => {
    sockets.length = 0;
  });

  it("reconnects once after the server disconnects it, and shows connected again", async () => {
    await mount();
    const socket = sockets[0]!;
    await act(async () => {
      socket.connected = true;
      socket.emit("connect");
    });
    expect(screen.getByTestId("state").textContent).toBe("connected");

    await act(async () => {
      socket.connected = false;
      socket.emit("disconnect", "io server disconnect");
    });
    expect(socket.connect).toHaveBeenCalledTimes(1);
    await act(async () => {
      await Promise.resolve();
    });
    expect(screen.getByTestId("state").textContent).toBe("connected");
  });

  it("does not reconnect a second time without a connection in between", async () => {
    await mount();
    const socket = sockets[0]!;
    socket.connect.mockImplementation(() => socket); // the reconnect never succeeds
    await act(async () => {
      socket.emit("connect");
    });
    await act(async () => {
      socket.emit("disconnect", "io server disconnect");
    });
    await act(async () => {
      socket.emit("disconnect", "io server disconnect");
    });
    expect(socket.connect).toHaveBeenCalledTimes(1);
  });

  it("stops and says so when the new handshake is refused with FORBIDDEN", async () => {
    await mount();
    const socket = sockets[0]!;
    socket.connect.mockImplementation(() => {
      queueMicrotask(() => socket.emit("connect_error", new Error("FORBIDDEN")));
      return socket;
    });
    await act(async () => {
      socket.emit("connect");
    });
    await act(async () => {
      socket.emit("disconnect", "io server disconnect");
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(screen.getByTestId("state").textContent).toBe("offline");
    expect(screen.getByTestId("error").textContent).toMatch(/no longer have access/i);
    expect(socket.connect).toHaveBeenCalledTimes(1);
    // A later server disconnect does not start another attempt.
    await act(async () => {
      socket.emit("disconnect", "io server disconnect");
    });
    expect(socket.connect).toHaveBeenCalledTimes(1);
  });

  it("leaves transport drops to socket.io's own reconnection", async () => {
    await mount();
    const socket = sockets[0]!;
    await act(async () => {
      socket.emit("connect");
    });
    await act(async () => {
      socket.emit("disconnect", "transport close");
    });
    expect(socket.connect).not.toHaveBeenCalled();
    expect(screen.getByTestId("state").textContent).toBe("reconnecting");
  });
});
