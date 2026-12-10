export const serviceCatalog = [
  { id: "hajj-umrah", title: "serviceHajjTitle", description: "serviceHajjDescription", alt: "serviceHajjAlt", width: 678 },
  { id: "hotel-catering", title: "serviceHotelTitle", description: "serviceHotelDescription", alt: "serviceHotelAlt", width: 1080 },
  { id: "central-kitchens", title: "serviceKitchensTitle", description: "serviceKitchensDescription", alt: "serviceKitchensAlt", width: 960 },
  { id: "ready-meals", title: "serviceMealsTitle", description: "serviceMealsDescription", alt: "serviceMealsAlt", width: 960 },
] as const;

export type ServiceId = (typeof serviceCatalog)[number]["id"];

export function serviceAnchor(id: ServiceId) {
  return `service-${id}`;
}
