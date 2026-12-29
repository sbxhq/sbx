import {
  type ServiceId,
  type ServiceResourceId,
  type ServiceResourceStatus,
  ServiceResourceStatuses,
} from "@sbx/contract";

/** A resource the sandbox has, as the plan needs to see it. */
export type RecordedResource<Service extends string = ServiceId> = {
  readonly id: ServiceResourceId;
  readonly name: string;
  readonly serviceId: Service;
  readonly status: ServiceResourceStatus;
  /** Whether anything was made at the service for it (a location is recorded). */
  readonly located: boolean;
  /** Not ready, and the recipe names another project or database for it than when it was recorded. */
  readonly moved: boolean;
};

/** A service the recipe names. */
export type WantedService<Options, Service extends string = ServiceId> = {
  readonly name: string;
  readonly serviceId: Service;
  readonly options: Options;
};

/**
 * What an operation does to a sandbox's resources, given the recipe as it is now. Nothing here
 * deletes a resource that was made: `forget` only drops a row that holds nothing at the service (a
 * refusal before anything was made), and `replace` deletes what an attempt whose answer was lost may
 * have started.
 */
export type ServicePlan<Options, Service extends string = ServiceId> = {
  /** Attached and named again as they are; made already or being made. */
  readonly keep: ReadonlyArray<ServiceResourceId>;
  /** Refused last time and named again: made again in the same row. */
  readonly retry: ReadonlyArray<ServiceResourceId>;
  /** Refused before anything was recorded as made, and moved: deleted, and made anew in `make`. */
  readonly replace: ReadonlyArray<ServiceResourceId>;
  /** Detached, and named again with the same service: back in the app's env. */
  readonly reattach: ReadonlyArray<ServiceResourceId>;
  /** No longer named, or named for another service, project or database now: kept, out of the app's env. */
  readonly detach: ReadonlyArray<ServiceResourceId>;
  readonly forget: ReadonlyArray<ServiceResourceId>;
  /** Named with nothing to keep, retry or reattach: a new resource each. */
  readonly make: ReadonlyArray<WantedService<Options, Service>>;
};

/** In the app's env, or on its way there: everything but detached and deleting ones. */
const isAttached = (recordedResource: RecordedResource<string>) =>
  recordedResource.status !== ServiceResourceStatuses.Detached &&
  recordedResource.status !== ServiceResourceStatuses.Deleting;

/**
 * Out of the env, while keeping whatever was made: a resource with a location detaches; a refused
 * one without one holds nothing and goes; one still being made is left to its operation.
 */
const letGo = (
  recordedResource: RecordedResource<string>,
  detach: Array<ServiceResourceId>,
  forget: Array<ServiceResourceId>,
) => {
  if (recordedResource.status === ServiceResourceStatuses.Creating) return;
  if (recordedResource.located) {
    detach.push(recordedResource.id);
    return;
  }
  forget.push(recordedResource.id);
};

/**
 * The plan for a sandbox's resources: data in, data out, walked against its rules in
 * `tools/service-plan`. Options never cause a
 * ready resource to be made again: they apply only when a resource is made.
 */
export const servicePlan = <Options, Service extends string = ServiceId>(
  recordedResources: ReadonlyArray<RecordedResource<Service>>,
  wantedServices: ReadonlyArray<WantedService<Options, Service>>,
): ServicePlan<Options, Service> => {
  const keep: Array<ServiceResourceId> = [];
  const retry: Array<ServiceResourceId> = [];
  const replace: Array<ServiceResourceId> = [];
  const reattach: Array<ServiceResourceId> = [];
  const detach: Array<ServiceResourceId> = [];
  const forget: Array<ServiceResourceId> = [];
  const make: Array<WantedService<Options, Service>> = [];
  const attached = recordedResources.filter(isAttached);

  for (const recordedResource of attached) {
    const wanted = wantedServices.find(({ name }) => name === recordedResource.name);
    if (wanted?.serviceId !== recordedResource.serviceId) letGo(recordedResource, detach, forget);
  }

  const holdingName = attached.filter(({ id }) => !detach.includes(id) && !forget.includes(id));

  for (const wanted of wantedServices) {
    const current = attached.find(
      ({ name, serviceId }) => name === wanted.name && serviceId === wanted.serviceId,
    );
    if (current?.status === ServiceResourceStatuses.Failed && current.moved) {
      if (current.located) detach.push(current.id);
      else replace.push(current.id);
      make.push(wanted);
      continue;
    }
    if (current?.status === ServiceResourceStatuses.Failed) {
      retry.push(current.id);
      continue;
    }
    if (current !== undefined) {
      keep.push(current.id);
      continue;
    }
    // One of another service still being made under this name holds it until its operation ends.
    if (holdingName.some(({ name }) => name === wanted.name)) continue;
    // The newest detached one of the same name and service, which the ids order by.
    const detached = recordedResources
      .filter(
        ({ name, serviceId, status, moved }) =>
          status === ServiceResourceStatuses.Detached &&
          !moved &&
          name === wanted.name &&
          serviceId === wanted.serviceId,
      )
      .toSorted((left, right) => right.id.localeCompare(left.id))[0];
    if (detached !== undefined) {
      reattach.push(detached.id);
      continue;
    }
    make.push(wanted);
  }

  return { keep, retry, replace, reattach, detach, forget, make };
};
