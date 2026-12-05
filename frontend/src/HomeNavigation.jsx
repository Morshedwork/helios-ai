import React, {useEffect, useId, useRef, useState} from 'react';
import {ArrowUpRight, Menu, X} from 'lucide-react';
import './home-navigation.css';

const desktop = '(min-width: 1001px)';

export default function HomeNavigation({brand, links, onHome, onDemo, demoPending, session}) {
  const [expanded, setExpanded] = useState(false);
  const navId = useId();
  const header = useRef(null);
  const toggle = useRef(null);
  const hasWorkspace = session?.mode === 'demo' || session?.mode === 'account';

  useEffect(() => {
    if (!expanded) return;

    const wideScreen = matchMedia(desktop);
    function dismissOutside(event) {
      if (!header.current?.contains(event.target)) setExpanded(false);
    }
    function dismissOnEscape(event) {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      setExpanded(false);
      toggle.current?.focus();
    }
    function resetOnResize() {
      if (wideScreen.matches) setExpanded(false);
    }

    document.addEventListener('pointerdown', dismissOutside);
    document.addEventListener('keydown', dismissOnEscape);
    wideScreen.addEventListener('change', resetOnResize);
    return () => {
      document.removeEventListener('pointerdown', dismissOutside);
      document.removeEventListener('keydown', dismissOnEscape);
      wideScreen.removeEventListener('change', resetOnResize);
    };
  }, [expanded]);

  function returnHome(event) {
    if (event.button !== 0 || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    event.preventDefault();
    setExpanded(false);
    if (location.hash !== '#home') history.replaceState(history.state, '', '#home');
    onHome();
  }

  return <header className="home-nav" ref={header} onBlur={event => {
    if (!event.currentTarget.contains(event.relatedTarget)) setExpanded(false);
  }}>
    <a className="home-brand" href="#home" onClick={returnHome} aria-label="Helios home">{brand}Helios</a>
    <button className="home-menu-toggle" type="button" ref={toggle} aria-expanded={expanded} aria-controls={navId}
      onClick={() => setExpanded(open => !open)}>
      {expanded ? <X size={18} aria-hidden="true"/> : <Menu size={18} aria-hidden="true"/>}
      Menu
    </button>
    <nav className="home-nav-panel" id={navId} aria-label="Platform navigation" data-expanded={expanded}>
      {links.map(({name, hash}) => <a href={'#'+hash} key={hash} onClick={() => setExpanded(false)}>{name}</a>)}
      {!hasWorkspace && <a className="home-menu-sign-in" href="#login" onClick={() => setExpanded(false)}>Sign in</a>}
    </nav>
    <div className="home-nav-actions">
      {!hasWorkspace && <a className="home-nav-sign-in" href="#login">Sign in</a>}
      {hasWorkspace
        ? <a className="home-enter" href="#dashboard">Open workspace <ArrowUpRight size={14} aria-hidden="true"/></a>
        : <button className="home-enter" type="button" disabled={demoPending} onClick={() => {
          setExpanded(false);
          onDemo();
        }}>{demoPending ? 'Opening demo…' : 'Try free demo'} <ArrowUpRight size={14} aria-hidden="true"/></button>}
    </div>
  </header>;
}
