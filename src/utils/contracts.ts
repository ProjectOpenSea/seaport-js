import { Contract, type ContractRunner } from "ethers"
import { DomainRegistryABI } from "../abi/DomainRegistry"
import { ERC20ABI } from "../abi/ERC20"
import { ERC721ABI } from "../abi/ERC721"
import { ERC1155ABI } from "../abi/ERC1155"
import { SeaportABI } from "../abi/Seaport"
import type {
  DomainRegistry,
  ERC20,
  ERC721,
  ERC1155,
  Seaport,
} from "../typechain-types"

// TypeChain's factories would ship a second copy of each ABI, so contracts are
// built from src/abi and given the generated types here instead.

export const connectSeaport = (address: string, runner?: ContractRunner) =>
  new Contract(address, SeaportABI, runner) as unknown as Seaport

export const connectDomainRegistry = (
  address: string,
  runner?: ContractRunner,
) =>
  new Contract(address, DomainRegistryABI, runner) as unknown as DomainRegistry

export const connectERC20 = (address: string, runner?: ContractRunner) =>
  new Contract(address, ERC20ABI, runner) as unknown as ERC20

export const connectERC721 = (address: string, runner?: ContractRunner) =>
  new Contract(address, ERC721ABI, runner) as unknown as ERC721

export const connectERC1155 = (address: string, runner?: ContractRunner) =>
  new Contract(address, ERC1155ABI, runner) as unknown as ERC1155
