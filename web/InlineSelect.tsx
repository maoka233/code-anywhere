import React from 'react';
import {ChevronDown} from 'lucide-react';

interface Props extends Omit<React.SelectHTMLAttributes<HTMLSelectElement>,'className'> {
 label:string;
 display:string;
 className?:string;
}
/** A real native select over a compact text/chevron label. iOS opens its own
 * picker directly; no intermediate settings dialog, duplicate state or focus trap. */
export function InlineSelect({label,display,className='',disabled,children,...props}:Props){
 return <label className={'inline-selector '+className} data-disabled={disabled?'true':undefined} title={props.title||label}>
  <span className="inline-selector-value" aria-hidden="true">{display}</span><ChevronDown size={13} aria-hidden="true"/>
  <select {...props} aria-label={label} disabled={disabled}>{children}</select>
 </label>;
}
