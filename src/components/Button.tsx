import { Component, ReactNode } from "react";
import { Icon, IconName } from "./Icon";

interface Props {
  variant?: "primary" | "secondary" | "ghost";
  icon?: IconName;
  onClick?: () => void;
  disabled?: boolean;
  busy?: boolean;
  label?: string;
  children: ReactNode;
}

/** Brand button: pill shape, 48px hit area. */
export class Button extends Component<Props> {
  render() {
    const { variant = "primary", icon, onClick, disabled, busy, label, children } = this.props;
    return (
      <button className={`btn btn--${variant}${busy ? " is-busy" : ""}`} type="button" onClick={onClick}
        disabled={disabled || busy} aria-busy={busy || undefined} aria-label={label}>
        {icon && <Icon name={icon} />}<span>{children}</span>
      </button>
    );
  }
}
