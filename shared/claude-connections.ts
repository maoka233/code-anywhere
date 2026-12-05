/** Public connection metadata only. Credentials never leave the host. */
export interface ClaudeConnection {
 id:string; name:string; kind:'gateway'; baseUrl:string; model:string; effort:string;
 protocol:'anthropic'; authMode:'api-key'|'bearer';
 hasKey:boolean; updatedAt:number; sourceProvider?:string; isDefault?:boolean;
}
