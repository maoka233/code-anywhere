import React, {useEffect, useRef, useState} from 'react';
import {Check, ChevronDown, Sparkles} from 'lucide-react';

export type ActiveEngineId = 'pi' | 'claude' | 'agy';
export type EngineId = ActiveEngineId | 'codex' | 'opencode' | 'grokbuild';

export interface EngineDefinition {
  id: EngineId;
  name: string;
  shortName: string;
  vendor: string;
  description: string;
  href?: string;
  status: 'active' | 'planned';
}

/** Single source of truth for active and upcoming native CLI engines.
 *  When a new engine adapter is wired up, setting `status: 'active'` and `href`
 *  automatically promotes it into live navigation without layout rewrites. */
export const ENGINE_CATALOG: readonly EngineDefinition[] = [
  {
    id: 'pi',
    name: 'Pi',
    shortName: 'Pi',
    vendor: 'Pi Coding Agent',
    description: '原生 Pi CLI · 多上游模型路由',
    href: '/',
    status: 'active',
  },
  {
    id: 'claude',
    name: 'Claude Code',
    shortName: 'Claude',
    vendor: 'Anthropic',
    description: '官方 Claude Agent SDK · 原生命令与推理',
    href: '/claude',
    status: 'active',
  },
  {
    id: 'agy',
    name: 'Antigravity',
    shortName: 'Antigravity',
    vendor: 'Google DeepMind',
    description: '官方 agy 原生流 · 多账号无缝续聊',
    href: '/antigravity',
    status: 'active',
  },
  {
    id: 'codex',
    name: 'Codex CLI',
    shortName: 'Codex',
    vendor: 'OpenAI',
    description: '预留原生 CLI 适配槽位',
    status: 'planned',
  },
  {
    id: 'opencode',
    name: 'OpenCode',
    shortName: 'OpenCode',
    vendor: 'SST / OpenCode',
    description: '预留原生终端代理适配槽位',
    status: 'planned',
  },
  {
    id: 'grokbuild',
    name: 'GrokBuild',
    shortName: 'GrokBuild',
    vendor: 'xAI',
    description: '预留原生构建代理适配槽位',
    status: 'planned',
  },
];

export function EngineMark({engine, size = 15, className = ''}: {engine: EngineId; size?: number; className?: string}) {
  switch (engine) {
    case 'pi':
      // Crisp geometric Pi monogram
      return (
        <svg className={'engine-mark engine-mark-pi ' + className} width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <path d="M5 7.2h14" stroke="#147258" strokeWidth="2.3" strokeLinecap="round" />
          <path d="M9.2 7.2v9.3c0 1.4-.5 2.3-1.5 2.8" stroke="#147258" strokeWidth="2.2" strokeLinecap="round" />
          <path d="M15.2 7.2v8.2c0 1.8.8 2.6 2.2 2.6.6 0 1.1-.1 1.5-.3" stroke="#147258" strokeWidth="2.2" strokeLinecap="round" />
        </svg>
      );
    case 'claude':
      // Iconic multi-ray Anthropic Claude spark in signature warm terracotta
      return (
        <svg className={'engine-mark engine-mark-claude ' + className} width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <g stroke="#d97757" strokeWidth="2.15" strokeLinecap="round">
            <path d="M12 3.2v17.6" />
            <path d="M3.2 12h17.6" />
            <path d="M5.8 5.8l12.4 12.4" />
            <path d="M18.2 5.8L5.8 18.2" />
            <path d="M8.7 3.9l6.6 16.2" />
            <path d="M3.9 15.3l16.2-6.6" />
          </g>
          <circle cx="12" cy="12" r="2.2" fill="#d97757" />
        </svg>
      );
    case 'agy':
      // Official-style Antigravity delta-arch 'A' emblem
      return (
        <svg className={'engine-mark engine-mark-agy ' + className} width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <path
            d="M12 3.4L4.2 19.8h3.3l1.8-4h5.4l1.8 4h3.3L12 3.4zm-1.5 9.6L12 9.4l1.5 3.6h-3z"
            fill="#1a73e8"
          />
        </svg>
      );
    case 'codex':
      return (
        <svg className={'engine-mark engine-mark-codex ' + className} width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <polygon points="12,3.2 19.6,7.6 19.6,16.4 12,20.8 4.4,16.4 4.4,7.6" stroke="#10a37f" strokeWidth="2" strokeLinejoin="round" />
          <path d="M9.2 10l2.8 2-2.8 2M13 14h2.5" stroke="#10a37f" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      );
    case 'opencode':
      return (
        <svg className={'engine-mark engine-mark-opencode ' + className} width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <rect x="4" y="4" width="16" height="16" rx="4.5" stroke="#4f46e5" strokeWidth="2" />
          <path d="M9.5 9L6.8 12l2.7 3M14.5 9l2.7 3-2.7 3" stroke="#4f46e5" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      );
    case 'grokbuild':
      return (
        <svg className={'engine-mark engine-mark-grok ' + className} width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <circle cx="12" cy="12" r="8.2" stroke="currentColor" strokeWidth="1.9" strokeOpacity="0.75" />
          <path d="M7.5 16.8L16.8 7.2" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" />
        </svg>
      );
  }
}

export function EngineSwitcher({current}: {current: ActiveEngineId}) {
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);
  const activeEngines = ENGINE_CATALOG.filter(e => e.status === 'active');
  const plannedEngines = ENGINE_CATALOG.filter(e => e.status === 'planned');
  const pinned = activeEngines.slice(0, 3);

  useEffect(() => {
    if (!open) return;
    const onPointer = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onPointer);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onPointer);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  return (
    <div className="engine-switcher-wrap" ref={wrapRef}>
      <nav className="sidebar-engines" aria-label="选择执行引擎">
        {pinned.map(item => (
          <a
            key={item.id}
            href={item.href}
            aria-current={current === item.id ? 'page' : undefined}
            title={item.name + ' · ' + item.description}
          >
            <EngineMark engine={item.id} size={14} />
            <span>{item.shortName}</span>
          </a>
        ))}
        <button
          type="button"
          className={'engine-catalog-trigger' + (open ? ' is-open' : '')}
          aria-label="展开全部引擎与扩展目录"
          aria-expanded={open}
          title="查看全部引擎与可扩展槽位"
          onClick={() => setOpen(v => !v)}
        >
          <ChevronDown size={13} />
        </button>
      </nav>
      {open && (
        <div className="engine-catalog-popover" role="region" aria-label="引擎目录">
          <div className="engine-catalog-section-label">已启用原生引擎</div>
          {activeEngines.map(item => {
            const selected = current === item.id;
            return (
              <a
                key={item.id}
                href={item.href}
                className={'engine-catalog-item' + (selected ? ' is-selected' : '')}
                aria-current={selected ? 'page' : undefined}
                onClick={() => setOpen(false)}
              >
                <span className="engine-catalog-icon"><EngineMark engine={item.id} size={17} /></span>
                <span className="engine-catalog-copy">
                  <strong>{item.name}</strong>
                  <small>{item.description}</small>
                </span>
                {selected && <Check size={15} className="engine-catalog-check" />}
              </a>
            );
          })}
          {plannedEngines.length > 0 && (
            <>
              <div className="engine-catalog-divider" />
              <div className="engine-catalog-section-label">
                <Sparkles size={11} />
                <span>可扩展 CLI 架构预留</span>
              </div>
              {plannedEngines.map(item => (
                <div key={item.id} className="engine-catalog-item is-planned" aria-disabled="true">
                  <span className="engine-catalog-icon"><EngineMark engine={item.id} size={16} /></span>
                  <span className="engine-catalog-copy">
                    <strong>{item.name} <em>待接入</em></strong>
                    <small>{item.vendor} · {item.description}</small>
                  </span>
                </div>
              ))}
            </>
          )}
        </div>
      )}
    </div>
  );
}
