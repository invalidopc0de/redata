import '@blueprintjs/core/lib/css/blueprint.css';
import '@blueprintjs/icons/lib/css/blueprint-icons.css';
import './App.css'

import {Provider} from 'urql';
import {client} from './api/client';
import Search from "./pages/Search.tsx";
import Home from "./pages/Home.tsx";
import {BrowserRouter, Route, Routes} from "react-router";
import RunInfo from "./pages/RunInfo.tsx";
import Explorer from "./pages/Explorer.tsx";

function App() {

  return (
      <Provider value={client}>
          <BrowserRouter>
              <Routes>
                  <Route index element={<Home />} />
                  <Route path={"search"} element={<Search/>} />
                  <Route path={"run/:runId"} element={<RunInfo />} />
                  <Route path={"explorer/:viewId?"} element={<Explorer />} />
              </Routes>
          </BrowserRouter>
      </Provider>
  )
}

export default App
