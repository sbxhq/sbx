import { useParams } from "@tanstack/react-router";

export const useSlug = () => useParams({ from: "/_signed-in/$slug" }).slug;
