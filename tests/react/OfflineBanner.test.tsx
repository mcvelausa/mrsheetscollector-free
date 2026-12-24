import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import OfflineBanner from "../../src/components/OfflineBanner";

const baseProps = {
  online: true,
  offlineSession: false,
  pendingCount: 0,
  pendingEdits: 0,
  syncingEdits: false,
  syncNotice: null as string | null,
  onDismissNotice: vi.fn(),
  connecting: false,
  onConnect: vi.fn(),
};

describe("OfflineBanner", () => {
  it("renders nothing when online with an active session and no pending sync state", () => {
    const { container } = render(<OfflineBanner {...baseProps} />);
    expect(container).toBeEmptyDOMElement();
  });

  it("shows syncing progress banner when online and sending queued edits", () => {
    render(
      <OfflineBanner
        {...baseProps}
        syncingEdits={true}
        pendingEdits={3}
      />
    );

    expect(screen.getByRole("status")).toHaveTextContent(
      /Enviando a Google Sheets 3 cambios hechos sin conexión/i
    );
  });

  it("displays syncNotice and dismisses it when clicking the close button", async () => {
    const user = userEvent.setup();
    const onDismissNotice = vi.fn();

    render(
      <OfflineBanner
        {...baseProps}
        syncNotice="Se enviaron 2 cambios a Google Sheets."
        onDismissNotice={onDismissNotice}
      />
    );

    expect(screen.getByRole("status")).toHaveTextContent(
      "Se enviaron 2 cambios a Google Sheets."
    );

    await user.click(screen.getByRole("button", { name: "Cerrar" }));
    expect(onDismissNotice).toHaveBeenCalledTimes(1);
  });

  it("shows local-copy banner with Google connect button during an offline session", async () => {
    const user = userEvent.setup();
    const onConnect = vi.fn();

    render(
      <OfflineBanner
        {...baseProps}
        online={true}
        offlineSession={true}
        pendingCount={4}
        pendingEdits={2}
        onConnect={onConnect}
      />
    );

    expect(
      screen.getByText(/guardar los 4 productos pendientes/i)
    ).toBeInTheDocument();
    expect(
      screen.getByText(/2 cambios en tus Sheets esperan en este equipo/i)
    ).toBeInTheDocument();

    const connectBtn = screen.getByRole("button", { name: /Conectar con Google/i });
    expect(connectBtn).toBeEnabled();
    await user.click(connectBtn);
    expect(onConnect).toHaveBeenCalledTimes(1);
  });

  it("renders full offline status and toggles feature details on click", async () => {
    const user = userEvent.setup();

    render(
      <OfflineBanner
        {...baseProps}
        online={false}
        pendingCount={1}
      />
    );

    expect(screen.getByRole("status")).toHaveTextContent(/Sin conexión\./i);
    expect(screen.queryByText("Funciona")).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "¿Qué funciona?" }));
    expect(screen.getByText("Funciona")).toBeInTheDocument();
    expect(screen.getByText("Desactivado hasta que vuelva internet")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Ocultar" }));
    expect(screen.queryByText("Funciona")).not.toBeInTheDocument();
  });
});
