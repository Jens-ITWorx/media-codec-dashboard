import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { AutomationAdministration } from "../components/AutomationAdministration";
import { fetchTdarrWorkspace } from "../lib/api";
vi.mock("../lib/api",()=>({fetchTdarrWorkspace:vi.fn()}));
vi.mock("../components/QualityRetries",()=>({QualityRetries:()=> <div>Veilige kwaliteitspogingen</div>}));
afterEach(()=>{cleanup();vi.resetAllMocks();});
it("loads settings without starting work and offers a read-only retry",async()=>{
  vi.mocked(fetchTdarrWorkspace).mockRejectedValueOnce(new Error("Niet bereikbaar")).mockResolvedValueOnce({automation:null} as never);
  render(<AutomationAdministration />);
  expect(await screen.findByRole("alert")).toHaveTextContent("Niet bereikbaar");
  fireEvent.click(screen.getByRole("button",{name:"Opnieuw laden"}));
  expect(await screen.findByText(/Nieuwe toelating pauzeren onderbreekt geen lopende encode/)).toBeInTheDocument();
  expect(screen.getByText("Veilige kwaliteitspogingen")).toBeInTheDocument();
  expect(screen.getByRole("link",{name:"Verwerking"})).toHaveAttribute("href","/processing");
  expect(fetchTdarrWorkspace).toHaveBeenCalledTimes(2);
});
