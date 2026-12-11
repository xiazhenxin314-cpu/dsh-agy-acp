import type { Context } from '@deepseek-ai/cordis';
import { type TranslationTarget } from './gemini-translator.js';
export interface BridgedRouteHandle {
    readonly routeToken: string;
    readonly baseUrl: string;
    updateTarget(target: TranslationTarget): void;
    release(): void;
}
export declare class GeminiLoopbackServer {
    private readonly ctx;
    private live;
    private startPromise;
    private generation;
    private readonly routes;
    constructor(ctx: Context);
    start(): Promise<number>;
    registerRoute(initialTarget: TranslationTarget): Promise<BridgedRouteHandle>;
    dispose(): Promise<void>;
    private createImageResolver;
    private handleRequest;
}
