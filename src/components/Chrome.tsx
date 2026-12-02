import { Component } from "react";
import { Icon, IconName } from "./Icon";
import { Logo } from "./Logo";

export const SECTIONS: { id: string; label: string; icon: IconName }[] = [
  { id: "import", label: "Import", icon: "upload" },
  { id: "analyse", label: "Analyse", icon: "spectrum" },
  { id: "render", label: "Render", icon: "code" },
  { id: "library", label: "Library", icon: "folder" },
];

export class Header extends Component {
  render() {
    return (
      <header className="header">
        <div className="container header__bar">
          <a className="brand" href="#import" aria-label="Null Render, top">
            <Logo size={34} />
            <span className="brand__name">Null Render</span>
          </a>
          <nav className="nav" aria-label="Primary">
            {SECTIONS.map((s) => <a key={s.id} href={`#${s.id}`}>{s.label}</a>)}
          </nav>
        </div>
      </header>
    );
  }
}

interface TabState { active: string }

/** Bottom navigation for thumbs. Highlights the section in view. */
export class TabBar extends Component<object, TabState> {
  state: TabState = { active: "import" };
  private io?: IntersectionObserver;

  componentDidMount() {
    if (!("IntersectionObserver" in window)) return;
    this.io = new IntersectionObserver((entries) => {
      const hit = entries.filter((e) => e.isIntersecting).sort((a, b) => b.intersectionRatio - a.intersectionRatio)[0];
      if (hit) this.setState({ active: hit.target.id });
    }, { rootMargin: "-35% 0px -55% 0px", threshold: [0, 0.01, 0.5] });
    SECTIONS.forEach((s) => { const el = document.getElementById(s.id); if (el) this.io?.observe(el); });
  }
  componentWillUnmount() { this.io?.disconnect(); }

  render() {
    return (
      <nav className="tabbar" aria-label="Sections">
        {SECTIONS.map((s) => (
          <a key={s.id} href={`#${s.id}`} aria-current={this.state.active === s.id ? "true" : undefined}>
            <Icon name={s.icon} /><span>{s.label}</span>
          </a>
        ))}
      </nav>
    );
  }
}

export class Footer extends Component {
  render() {
    return (
      <footer className="footer">
        <div className="container footer__inner">
          <div className="footer__id">
            <Logo size={44} />
            <p>Null Render<br /><span>Ali Ghanbarzadeh · Alto Studio · Tehran</span></p>
          </div>
          <p className="footer__legal">
            Everything runs on this device. No file leaves your phone or computer.
            {" "}© {new Date().getFullYear()} Ali Ghanbarzadeh. Resonant Burgundy v1.0.
          </p>
        </div>
      </footer>
    );
  }
}
