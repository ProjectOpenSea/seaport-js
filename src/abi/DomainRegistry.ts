/** The canonical domain registry at DOMAIN_REGISTRY_ADDRESS. */
export const domainRegistryAbi = [
  {
    type: "function",
    name: "getDomain",
    inputs: [
      {
        name: "tag",
        type: "bytes4",
        internalType: "bytes4",
      },
      {
        name: "index",
        type: "uint256",
        internalType: "uint256",
      },
    ],
    outputs: [
      {
        name: "domain",
        type: "string",
        internalType: "string",
      },
    ],
    stateMutability: "view",
  },
  {
    type: "function",
    name: "getDomains",
    inputs: [
      {
        name: "tag",
        type: "bytes4",
        internalType: "bytes4",
      },
    ],
    outputs: [
      {
        name: "domains",
        type: "string[]",
        internalType: "string[]",
      },
    ],
    stateMutability: "view",
  },
  {
    type: "function",
    name: "getNumberOfDomains",
    inputs: [
      {
        name: "tag",
        type: "bytes4",
        internalType: "bytes4",
      },
    ],
    outputs: [
      {
        name: "totalDomains",
        type: "uint256",
        internalType: "uint256",
      },
    ],
    stateMutability: "view",
  },
  {
    type: "function",
    name: "setDomain",
    inputs: [
      {
        name: "domain",
        type: "string",
        internalType: "string",
      },
    ],
    outputs: [
      {
        name: "tag",
        type: "bytes4",
        internalType: "bytes4",
      },
    ],
    stateMutability: "nonpayable",
  },
  {
    type: "event",
    name: "DomainRegistered",
    inputs: [
      {
        name: "domain",
        type: "string",
        indexed: false,
        internalType: "string",
      },
      {
        name: "tag",
        type: "bytes4",
        indexed: false,
        internalType: "bytes4",
      },
      {
        name: "index",
        type: "uint256",
        indexed: false,
        internalType: "uint256",
      },
    ],
    anonymous: false,
  },
  {
    type: "error",
    name: "DomainAlreadyRegistered",
    inputs: [
      {
        name: "domain",
        type: "string",
        internalType: "string",
      },
    ],
  },
  {
    type: "error",
    name: "DomainIndexOutOfRange",
    inputs: [
      {
        name: "tag",
        type: "bytes4",
        internalType: "bytes4",
      },
      {
        name: "maxIndex",
        type: "uint256",
        internalType: "uint256",
      },
      {
        name: "suppliedIndex",
        type: "uint256",
        internalType: "uint256",
      },
    ],
  },
] as const
