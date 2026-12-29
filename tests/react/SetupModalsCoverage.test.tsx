import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const qr = vi.hoisted(() => ({ toDataURL: vi.fn() }));
vi.mock("qrcode", () => ({ default: qr }));
let clipboardWriteText: ReturnType<typeof vi.fn>;

import IphoneAppModal from "../../src/components/IphoneAppModal";
import { MacSetupModal } from "../../src/components/MacSetupModal";

describe("iPhone install modal", () => {
  beforeEach(() => {
    qr.toDataURL.mockReset().mockResolvedValue("data:image/png;base64,qr");
    clipboardWriteText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText: clipboardWriteText },
    });
    Object.defineProperty(navigator, "userAgent", { configurable: true, value: "Mozilla/5.0" });
    Object.defineProperty(navigator, "platform", { configurable: true, value: "MacIntel" });
    Object.defineProperty(navigator, "maxTouchPoints", { configurable: true, value: 0 });
    Object.defineProperty(window, "matchMedia", {
      configurable: true,
      value: vi.fn(() => ({ matches: false })),
    });
  });

  it("generates its QR code, copies the URL and reports when already installed", async () => {
    const onClose = vi.fn();
    const { rerender } = render(<IphoneAppModal onClose={onClose} />);
    expect(await screen.findByAltText("Código QR con la dirección de la app")).toHaveAttribute(
      "src",
      "data:image/png;base64,qr"
    );
    fireEvent.click(screen.getByRole("button", { name: "Copiar" }));
    expect(await screen.findByRole("button", { name: "Copiada" })).toBeInTheDocument();
    expect(clipboardWriteText).toHaveBeenCalledWith(`${window.location.origin}/`);
    fireEvent.click(screen.getByRole("button", { name: "Cerrar" }));
    expect(onClose).toHaveBeenCalledOnce();

    Object.defineProperty(window, "matchMedia", {
      configurable: true,
      value: vi.fn(() => ({ matches: true })),
    });
    rerender(<IphoneAppModal onClose={onClose} />);
    expect(await screen.findByText("Ya estás usando la app instalada.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Copiar" })).not.toBeInTheDocument();
  });

  it("skips QR generation on iOS, tolerates failed QR and clipboard services", async () => {
    clipboardWriteText = vi.fn().mockRejectedValue(new Error("blocked"));
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText: clipboardWriteText },
    });
    Object.defineProperty(navigator, "userAgent", { configurable: true, value: "iPhone" });
    Object.defineProperty(navigator, "platform", { configurable: true, value: "iPhone" });
    Object.defineProperty(navigator, "maxTouchPoints", { configurable: true, value: 5 });
    qr.toDataURL.mockRejectedValueOnce(new Error("QR unavailable"));
    render(<IphoneAppModal onClose={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "Copiar" }));
    await waitFor(() => expect(qr.toDataURL).not.toHaveBeenCalled());
    expect(screen.queryByAltText("Código QR con la dirección de la app")).not.toBeInTheDocument();
  });

  it("recognizes iPad desktop mode and closes from the backdrop", () => {
    Object.defineProperty(navigator, "userAgent", { configurable: true, value: "Mozilla/5.0" });
    Object.defineProperty(navigator, "platform", { configurable: true, value: "MacIntel" });
    Object.defineProperty(navigator, "maxTouchPoints", { configurable: true, value: 5 });
    const onClose = vi.fn();
    const { container } = render(<IphoneAppModal onClose={onClose} />);
    fireEvent.click(container.firstElementChild!);
    expect(onClose).toHaveBeenCalledOnce();
  });
});

describe("Mac setup modal", () => {
  it("copies both commands, downloads the setup script and closes", async () => {
    const onClose = vi.fn();
    const clipboard = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText: clipboard },
    });
    const anchorClick = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    render(<MacSetupModal onClose={onClose} />);

    const copyButtons = screen.getAllByRole("button", { name: "Copiar" });
    await act(async () => {
      fireEvent.click(copyButtons[0]);
      await Promise.resolve();
    });
    expect(await screen.findByText("Copiado")).toBeInTheDocument();
    await act(async () => {
      fireEvent.click(copyButtons[1]);
      await Promise.resolve();
    });
    expect(clipboard).toHaveBeenLastCalledWith('open -a "Visual Studio Code" inventarioia');

    fireEvent.click(screen.getByRole("button", { name: "Descargar script (.sh)" }));
    expect(anchorClick).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole("button", { name: "Entendido" }));
    expect(onClose).toHaveBeenCalledOnce();
  });
});
