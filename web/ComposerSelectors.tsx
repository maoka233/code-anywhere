import React from 'react';
/** Same grid and hit targets for both engines; native selects retain keyboard and mobile pickers. */
export function ComposerSelectors({columns,className='',children,...props}:React.HTMLAttributes<HTMLDivElement>&{columns:3|4}){
 return <div {...props} className={'composer-selectors '+className} role="group" aria-label="会话模型设置" style={{...props.style,'--selector-columns':columns} as React.CSSProperties}>{children}</div>;
}
