import {
  newId,
  ServiceResourceId,
  type ServiceResourceStatus,
  ServiceResourceStatuses,
} from "@sbx/contract";
import {
  type RecordedResource,
  servicePlan,
  type WantedService,
} from "@sbx/server/service/servicePlan";
import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";

/**
 * Every sandbox of up to two recorded resources (two names, two services, every status, with and
 * without a location, moved to another project or not) against every recipe of up to two services, with two option values, so the
 * plan's rules hold in every case, not only in the ones a test thought of.
 */
const SERVICES = ["first", "second"] as const;
const NAMES = ["db", "cache"] as const;
const STATUSES: ReadonlyArray<ServiceResourceStatus> = Object.values(ServiceResourceStatuses);
type Service = (typeof SERVICES)[number];

const newResourceId = () => Schema.decodeSync(ServiceResourceId)(newId("service_resource"));
const firstResourceId = newResourceId();
const secondResourceId = newResourceId();

const possibleResources = (serviceResourceId: ServiceResourceId) =>
  NAMES.flatMap((name) =>
    SERVICES.flatMap((serviceId) =>
      STATUSES.flatMap((status) =>
        [true, false]
          // A ready or detached resource was made, so it has a location.
          .filter(
            (located) =>
              located ||
              (status !== ServiceResourceStatuses.Ready &&
                status !== ServiceResourceStatuses.Detached),
          )
          // Only one that isn't ready can have moved.
          .flatMap((located) => {
            if (
              status !== ServiceResourceStatuses.Failed &&
              status !== ServiceResourceStatuses.Detached
            ) {
              return [{ located, moved: false }];
            }
            return [
              { located, moved: false },
              { located, moved: true },
            ];
          })
          .map(({ located, moved }): RecordedResource<Service> => ({
            id: serviceResourceId,
            name,
            serviceId,
            status,
            located,
            moved,
          })),
      ),
    ),
  );

/** A sandbox holds at most one attached resource per name (the unique index). */
const isConsistent = (recordedResources: ReadonlyArray<RecordedResource<Service>>) =>
  NAMES.every(
    (name) =>
      recordedResources.filter(
        (recordedResource) =>
          recordedResource.name === name &&
          recordedResource.status !== ServiceResourceStatuses.Detached &&
          recordedResource.status !== ServiceResourceStatuses.Deleting,
      ).length <= 1,
  );

const sandboxes: ReadonlyArray<ReadonlyArray<RecordedResource<Service>>> = [
  [],
  ...possibleResources(firstResourceId).map((recordedResource) => [recordedResource]),
  ...possibleResources(firstResourceId).flatMap((first) =>
    possibleResources(secondResourceId).map((second) => [first, second]),
  ),
].filter(isConsistent);

const wantedOf = (name: string, service: Service, options: string) => ({
  name,
  serviceId: service,
  options,
});
const oneService = NAMES.flatMap((name) =>
  SERVICES.flatMap((serviceId) =>
    ["a", "b"].map((options) => [wantedOf(name, serviceId, options)]),
  ),
);
const recipes: ReadonlyArray<ReadonlyArray<WantedService<string, Service>>> = [
  [],
  ...oneService,
  ...SERVICES.flatMap((first) =>
    SERVICES.map((second) => [wantedOf("db", first, "a"), wantedOf("cache", second, "a")]),
  ),
];

const cases = sandboxes.flatMap((recordedResources) =>
  recipes.map((wantedServices) => ({
    recordedResources,
    wantedServices,
    plan: servicePlan(recordedResources, wantedServices),
  })),
);

const touched = (plan: ReturnType<typeof servicePlan<string, Service>>) => [
  ...plan.keep,
  ...plan.retry,
  ...plan.replace,
  ...plan.reattach,
  ...plan.detach,
  ...plan.forget,
];

describe("servicePlan", () => {
  it("walks every case", () => {
    expect(cases.length).toBeGreaterThan(1000);
  });

  it("never lets go of anything made: only a resource without a location is forgotten", () => {
    for (const { recordedResources, plan } of cases) {
      for (const id of plan.forget) {
        const forgotten = recordedResources.find((recordedResource) => recordedResource.id === id);
        expect(forgotten?.located).toBe(false);
        expect(forgotten?.status).toBe(ServiceResourceStatuses.Failed);
      }
    }
  });

  it("replaces only a refused resource that moved before anything was made for it", () => {
    for (const { recordedResources, plan } of cases) {
      for (const id of plan.replace) {
        const replaced = recordedResources.find((recordedResource) => recordedResource.id === id);
        expect(replaced).toMatchObject({
          located: false,
          moved: true,
          status: ServiceResourceStatuses.Failed,
        });
      }
      for (const id of [...plan.retry, ...plan.reattach]) {
        expect(recordedResources.find((candidate) => candidate.id === id)?.moved).toBe(false);
      }
    }
  });

  it("leaves resources being deleted alone, and touches each resource once", () => {
    for (const { recordedResources, plan } of cases) {
      const ids = touched(plan);
      expect(new Set(ids).size).toBe(ids.length);
      for (const id of ids) {
        const recordedResource = recordedResources.find((candidate) => candidate.id === id);
        expect(recordedResource?.status).not.toBe(ServiceResourceStatuses.Deleting);
      }
    }
  });

  it("gives every named service exactly one resource, unless one being made holds its name", () => {
    for (const { recordedResources, wantedServices, plan } of cases) {
      for (const wanted of wantedServices) {
        const covering = [
          ...[...plan.keep, ...plan.retry, ...plan.reattach].filter((id) => {
            const recordedResource = recordedResources.find((candidate) => candidate.id === id);
            return (
              recordedResource?.name === wanted.name &&
              recordedResource.serviceId === wanted.serviceId
            );
          }),
          ...plan.make.filter(({ name }) => name === wanted.name),
        ];
        const heldByCreating = recordedResources.some(
          (recordedResource) =>
            recordedResource.name === wanted.name &&
            recordedResource.serviceId !== wanted.serviceId &&
            recordedResource.status === ServiceResourceStatuses.Creating,
        );
        let expectedCount = 1;
        if (heldByCreating) expectedCount = 0;
        expect(covering.length).toBe(expectedCount);
      }
    }
  });

  it("detaches what the recipe no longer names, and what it names for another service now", () => {
    for (const { recordedResources, wantedServices, plan } of cases) {
      for (const recordedResource of recordedResources) {
        const wanted = wantedServices.find(({ name }) => name === recordedResource.name);
        const stillNamed =
          wanted?.serviceId === recordedResource.serviceId && !recordedResource.moved;
        const attachedAndMade =
          (recordedResource.status === ServiceResourceStatuses.Ready ||
            recordedResource.status === ServiceResourceStatuses.Failed) &&
          recordedResource.located;
        if (!stillNamed && attachedAndMade) expect(plan.detach).toContain(recordedResource.id);
        if (stillNamed) expect(plan.detach).not.toContain(recordedResource.id);
      }
    }
  });

  it("reattaches a detached resource named again with its service, instead of making one", () => {
    for (const { recordedResources, wantedServices, plan } of cases) {
      for (const id of plan.reattach) {
        const reattached = recordedResources.find((candidate) => candidate.id === id);
        expect(reattached?.status).toBe(ServiceResourceStatuses.Detached);
        expect(
          wantedServices.some(
            ({ name, serviceId }) =>
              name === reattached?.name && serviceId === reattached.serviceId,
          ),
        ).toBe(true);
      }
    }
  });

  it("never makes a resource again because its options changed", () => {
    for (const { recordedResources, wantedServices, plan } of cases) {
      const otherOptions = wantedServices.map(({ name, serviceId }) => ({
        name,
        serviceId,
        options: "changed",
      }));
      const replanned = servicePlan(recordedResources, otherOptions);
      expect(touched(replanned)).toEqual(touched(plan));
      expect(replanned.make.map(({ name }) => name)).toEqual(plan.make.map(({ name }) => name));
    }
  });
});
