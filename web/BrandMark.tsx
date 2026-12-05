import React from 'react';
/** Same original vector mark in the shell, pairing screen, favicon and app icons. */
export function BrandMark({large=false}:{large?:boolean}){
 return <img className={'brand-mark'+(large?' large':'')} src="/icon.svg?v=5" alt="" aria-hidden="true" width={large?56:30} height={large?56:30} draggable={false}/>;
}
