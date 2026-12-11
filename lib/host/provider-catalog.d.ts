/**
 * Enumerates existing DSH `ctx.llm` providers/models for `./provider` without
 * fabricating standalone providers, and projects allowlisted models into
 * `AgyAdvertisedModel` entries for the AGY model picker.
 *
 * @module host/provider-catalog
 */
import type { Context } from '@deepseek-ai/cordis';
import type { AgyAdvertisedModel, AgyBridgedModelRef, AgyDshCatalogModel } from '../shared/contracts.js';
/** Read live models from DSH's `ctx.llm` registry (excluding `agy-acp` itself). */
export declare function listDshCatalogModels(ctx: Context): Promise<readonly AgyDshCatalogModel[]>;
/** Project only the user-allowlisted DSH models into AGY picker model descriptors. */
export declare function buildAdvertisedBridgedModels(catalog: readonly AgyDshCatalogModel[], enabledModels: readonly AgyBridgedModelRef[]): readonly AgyAdvertisedModel[];
