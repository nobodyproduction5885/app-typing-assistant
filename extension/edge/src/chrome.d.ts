declare namespace chrome {
  interface ChromeEvent<T extends (...args: never[]) => unknown> { addListener(callback: T): void; removeListener(callback: T): void; }
  interface Tab { id?: number; url?: string; windowId: number; active?: boolean; }
  interface Sender { id?: string; tab?: Tab; frameId?: number; documentId?: string; url?: string; }
  interface Port { name: string; sender?: Sender; postMessage(message: unknown): void; disconnect(): void; onMessage: ChromeEvent<(message: unknown) => void>; onDisconnect: ChromeEvent<() => void>; }
  namespace runtime {
    const id: string; const lastError: {message?: string} | undefined;
    const onConnect: ChromeEvent<(port: Port) => void>;
    const onInstalled: ChromeEvent<() => void>;
    const onMessage: ChromeEvent<(message: unknown, sender: Sender, respond: (reply: unknown) => void) => boolean | void>;
    function connect(options: {name: string}): Port;
    function connectNative(host: string): Port;
    function sendMessage(message: unknown): Promise<unknown>;
  }
  namespace storage { const local: {get(keys: string[]): Promise<Record<string, unknown>>; set(values: Record<string, unknown>): Promise<void>}; }
  namespace permissions {
    interface Permissions {origins?:string[];permissions?:string[];}
    const onAdded: ChromeEvent<(permissions: Permissions)=>void>;
    const onRemoved: ChromeEvent<(permissions: Permissions)=>void>;
    function request(options: {origins: string[]}): Promise<boolean>;
    function contains(options: {origins: string[]}): Promise<boolean>;
    function remove(options: {origins: string[]}): Promise<boolean>;
  }
  namespace scripting {
    function registerContentScripts(scripts: {id:string;matches:string[];js:string[];runAt:string;allFrames:boolean;persistAcrossSessions:boolean}[]): Promise<void>;
    function unregisterContentScripts(options:{ids:string[]}):Promise<void>;
    function getRegisteredContentScripts():Promise<{id:string}[]>;
    function executeScript(options:{target:{tabId:number};files:string[]}):Promise<unknown>;
  }
  namespace tabs {
    function query(options:{active?:boolean;currentWindow?:boolean}):Promise<Tab[]>;
    function get(id:number):Promise<Tab>;
    const onActivated: ChromeEvent<(info:{tabId:number;windowId:number})=>void>;
    const onRemoved: ChromeEvent<(id:number)=>void>;
  }
  namespace windows { function get(id:number):Promise<{focused:boolean}>; }
  namespace contextMenus {
    function create(options:{id:string;title:string;contexts:string[]}):void;
    function removeAll():Promise<void>;
    const onClicked: ChromeEvent<(info:{menuItemId:string|number;selectionText?:string;frameId?:number},tab?:Tab)=>void>;
  }
}
