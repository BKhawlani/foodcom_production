import type { ExpressionSpecification, StyleSpecification } from "maplibre-gl";
import type { Locale } from "./locales.ts";

const provider = "https://tiles.openfreemap.org";
const source = "openmaptiles";
const major = ["motorway", "trunk", "primary"];
const secondary = ["secondary", "tertiary"];
const districts = ["suburb", "quarter", "neighbourhood"];
const cities = ["city", "town"];

const color = {
  land: "#f3f3ef",
  neighborhood: "#eaece7",
  terrain: "#e4e8e1",
  water: "#d6dedc",
  building: "#d9dcd7",
  minor: "#c7cdc6",
  secondary: "#c4c9c2",
  arterial: "#a4aea6",
  road: "#fcfdfb",
  boundary: "#aeb6ae",
  label: "#4b574f",
  city: "#26362e",
};

function label(locale: Locale): ExpressionSpecification {
  const names: ExpressionSpecification[] = [["get", `name:${locale}`], ["get", `name_${locale}`]];
  return locale === "ar"
    ? ["coalesce", ...names, ["get", "name:nonlatin"], ["get", "name"], ["get", "name:latin"]]
    : ["coalesce", ...names, ["get", "name:en"], ["get", "name_en"], ["get", "name:latin"], ["get", "name"]];
}

export function contactMapStyle(locale: Locale): StyleSpecification {
  const textField = label(locale);
  const textPaint = { "text-color": color.label, "text-halo-color": color.land, "text-halo-width": 1.3 };
  return {
    version: 8,
    name: "Foodcom",
    glyphs: `${provider}/fonts/{fontstack}/{range}.pbf`,
    sources: { [source]: { type: "vector", url: `${provider}/planet` } },
    layers: [
      { id: "land", type: "background", paint: { "background-color": color.land } },
      {
        id: "neighborhoods", type: "fill", source, "source-layer": "landuse", minzoom: 9,
        filter: ["in", ["get", "class"], ["literal", ["residential", "industrial", "commercial"]]],
        paint: { "fill-color": color.neighborhood, "fill-opacity": .6 },
      },
      {
        id: "terrain", type: "fill", source, "source-layer": "landcover",
        paint: { "fill-color": color.terrain, "fill-opacity": .65 },
      },
      {
        id: "water", type: "fill", source, "source-layer": "water",
        paint: { "fill-color": color.water },
      },
      {
        id: "waterways", type: "line", source, "source-layer": "waterway", minzoom: 11,
        paint: { "line-color": color.water, "line-width": ["interpolate", ["linear"], ["zoom"], 11, .55, 16, 2] },
      },
      {
        id: "boundaries", type: "line", source, "source-layer": "boundary",
        filter: ["all", ["<=", ["get", "admin_level"], 8], ["!=", ["get", "maritime"], 1]],
        paint: { "line-color": color.boundary, "line-width": .85, "line-dasharray": [3, 3] },
      },
      {
        id: "buildings", type: "fill", source, "source-layer": "building", minzoom: 12,
        paint: { "fill-color": color.building, "fill-opacity": ["interpolate", ["linear"], ["zoom"], 12, .5, 15, .95] },
      },
      {
        id: "local-roads", type: "line", source, "source-layer": "transportation", minzoom: 11,
        filter: ["in", ["get", "class"], ["literal", ["minor", "service", "track"]]],
        layout: { "line-cap": "round", "line-join": "round" },
        paint: { "line-color": color.minor, "line-width": ["interpolate", ["linear"], ["zoom"], 11, .35, 14, 1.05, 18, 5] },
      },
      {
        id: "secondary-roads", type: "line", source, "source-layer": "transportation", minzoom: 8,
        filter: ["in", ["get", "class"], ["literal", secondary]],
        layout: { "line-cap": "round", "line-join": "round" },
        paint: { "line-color": color.secondary, "line-width": ["interpolate", ["linear"], ["zoom"], 8, .6, 12, 1.7, 17, 5.5] },
      },
      {
        id: "major-road-casing", type: "line", source, "source-layer": "transportation",
        filter: ["in", ["get", "class"], ["literal", major]],
        layout: { "line-cap": "round", "line-join": "round" },
        paint: { "line-color": color.arterial, "line-width": ["interpolate", ["linear"], ["zoom"], 6, 1.05, 12, 3.4, 17, 10] },
      },
      {
        id: "major-roads", type: "line", source, "source-layer": "transportation",
        filter: ["in", ["get", "class"], ["literal", major]],
        layout: { "line-cap": "round", "line-join": "round" },
        paint: { "line-color": color.road, "line-width": ["interpolate", ["linear"], ["zoom"], 6, .45, 12, 2, 17, 7.8] },
      },
      {
        id: "road-labels", type: "symbol", source, "source-layer": "transportation_name", minzoom: 11.8,
        filter: ["in", ["get", "class"], ["literal", [...major, ...secondary]]],
        layout: {
          "symbol-placement": "line", "symbol-spacing": 360, "text-field": textField,
          "text-font": ["Noto Sans Regular"], "text-size": ["interpolate", ["linear"], ["zoom"], 12, 10.5, 16, 12.5],
          "text-max-angle": 30,
        },
        paint: textPaint,
      },
      {
        id: "district-labels", type: "symbol", source, "source-layer": "place", minzoom: 10.5,
        filter: ["in", ["get", "class"], ["literal", districts]],
        layout: {
          "text-field": textField, "text-font": ["Noto Sans Regular"], "text-size": 12.5,
          "text-max-width": 8, "text-padding": 6,
        },
        paint: textPaint,
      },
      {
        id: "city-labels", type: "symbol", source, "source-layer": "place", minzoom: 6,
        filter: ["in", ["get", "class"], ["literal", cities]],
        layout: {
          "text-field": textField, "text-font": ["Noto Sans Bold"],
          "text-size": ["interpolate", ["linear"], ["zoom"], 7, 12, 13, 18],
          "text-max-width": 9, "text-padding": 8,
        },
        paint: { ...textPaint, "text-color": color.city, "text-halo-width": 1.6 },
      },
    ],
  };
}
