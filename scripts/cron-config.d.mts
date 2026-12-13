export declare const PLACEHOLDER_TOKEN_PATTERNS: readonly string[]
export declare function isPlaceholderToken(value: string): boolean
export declare function isLowEntropyToken(value: string): boolean
export declare function isValidCronToken(value: string): boolean
export declare const LOOPBACK_HOSTS: readonly string[]
export declare function isLoopbackHost(hostname: string): boolean
export declare function isAllowedCronHost(url: URL): boolean
export declare function isLocalHttpUrl(url: URL): boolean
export declare function isExpectedCronPath(url: URL, expectedPath: string): boolean
