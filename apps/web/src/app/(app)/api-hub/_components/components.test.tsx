import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { ConnectButton, ConnectDialogProvider } from "./connect-dialog";
import { ProviderTile } from "./provider-tile";
import { StatusPill } from "./status-pill";

describe("API Hub components", () => {
  it("labels connection statuses", () => {
    render(<StatusPill status="invalid_key" />);
    expect(screen.getByText("Invalid key")).toBeInTheDocument();
  });

  it("hides management controls from non-admins", () => {
    render(
      <ConnectDialogProvider canManage={false}>
        <ConnectButton />
        <ProviderTile provider="anthropic" count={0} status={null} />
      </ConnectDialogProvider>,
    );
    expect(screen.queryByRole("button", { name: /Add connection/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /Add Anthropic connection/ })).toBeNull();
    expect(screen.getByText("Anthropic")).toBeInTheDocument();
  });

  it("opens the connect form preselected from a provider tile", () => {
    render(
      <ConnectDialogProvider canManage>
        <ProviderTile provider="groq" count={0} status={null} />
      </ConnectDialogProvider>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Add Groq connection" }));
    expect(screen.getByRole("radio", { name: "Groq" })).toBeChecked();
    expect(screen.getByLabelText("API key")).toHaveAttribute("type", "password");
    expect(screen.getByLabelText("API key")).toHaveAttribute("autocomplete", "off");
    expect(screen.queryByLabelText("Base URL")).toBeNull();

    fireEvent.click(screen.getByRole("radio", { name: "Custom endpoint" }));
    expect(screen.getByLabelText("Base URL")).toBeInTheDocument();
  });

  it("warns when a key does not match the provider format", () => {
    render(
      <ConnectDialogProvider canManage>
        <ConnectButton provider="anthropic" />
      </ConnectDialogProvider>,
    );
    fireEvent.click(screen.getByRole("button", { name: /Add connection/ }));
    fireEvent.change(screen.getByLabelText("API key"), { target: { value: "gsk_wrongprovider" } });
    expect(screen.getByText(/doesn't look like a Anthropic key/)).toBeInTheDocument();
  });
});
