import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { SignedOutScreen } from "../../src/components/SignedOutScreen";
import { setLang } from "../../src/lib/i18n";

describe("SignedOutScreen", () => {
  it("renders main heading and triggers onSignIn when clicking the Google button", async () => {
    const user = userEvent.setup();
    const onSignIn = vi.fn();

    render(
      <SignedOutScreen
        onSignIn={onSignIn}
        isSigningIn={false}
        notice={null}
      />
    );

    expect(
      screen.getByRole("heading", { name: /Tu archivador incansable de colecciones/i })
    ).toBeInTheDocument();

    const signInBtn = screen.getByRole("button", { name: /Iniciar sesión con Google/i });
    expect(signInBtn).toBeEnabled();

    await user.click(signInBtn);
    expect(onSignIn).toHaveBeenCalledTimes(1);
  });

  it("disables the button and shows 'Conectando...' while signing in", () => {
    render(
      <SignedOutScreen
        onSignIn={vi.fn()}
        isSigningIn={true}
        notice={null}
      />
    );

    const signInBtn = screen.getByRole("button", { name: /Conectando\.\.\./i });
    expect(signInBtn).toBeDisabled();
  });

  it("shows error notice and direct sign-in fallback only when notice and handler are present", async () => {
    const user = userEvent.setup();
    const onDirectSignIn = vi.fn();

    const { rerender } = render(
      <SignedOutScreen
        onSignIn={vi.fn()}
        onDirectSignIn={onDirectSignIn}
        isSigningIn={false}
        notice={null}
      />
    );

    expect(
      screen.queryByRole("button", { name: /Conectar en modo directo/i })
    ).not.toBeInTheDocument();

    rerender(
      <SignedOutScreen
        onSignIn={vi.fn()}
        onDirectSignIn={onDirectSignIn}
        isSigningIn={false}
        notice="El navegador bloqueó la ventana emergente."
      />
    );

    expect(
      screen.getByText("El navegador bloqueó la ventana emergente.")
    ).toBeInTheDocument();

    const directBtn = screen.getByRole("button", { name: /Conectar en modo directo/i });
    await user.click(directBtn);
    expect(onDirectSignIn).toHaveBeenCalledTimes(1);
  });

  it("renders translated copy when English language is selected", () => {
    setLang("en");

    render(
      <SignedOutScreen
        onSignIn={vi.fn()}
        isSigningIn={false}
        notice={null}
      />
    );

    expect(
      screen.getByRole("button", { name: /Sign in with Google/i })
    ).toBeInTheDocument();
  });
});
