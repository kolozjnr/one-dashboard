import { writeFile } from "node:fs/promises";
import openapiTS, { astToString } from "openapi-typescript";

const source = process.env.METRISPOT_OPENAPI_URL ?? "http://localhost:4100/api/v1/openapi.json";
const output = new URL("../lib/api/generated.ts", import.meta.url);
const ast = await openapiTS(source);
await writeFile(output, astToString(ast), "utf8");
process.stdout.write(`Generated frontend API types from ${source}\n`);
